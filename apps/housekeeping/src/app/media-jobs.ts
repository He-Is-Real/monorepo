import { PubSub, type Topic } from '@google-cloud/pubsub';
import { londonEvening, MAX_TRIES } from '@heisreal/logging';
import {
  runWithEvent,
  startEvent,
  timeExternal,
  traceAttributes,
  traceIdField,
  type WideEvent,
  writeErrorLine,
  writeRetryLimit,
} from '@heisreal/logging/event';
import { retryOnConflict, runQuery } from '@heisreal/database';
import { withTimeout } from '@heisreal/secrets';
import type { Task, TaskContext, TaskResult } from './tasks';

/**
 * The media job table's chores (Joel, 2026-11-07: media-job-table.html,
 * media-worker-final.html section 1 step 7). A job lives in the mediaJob table until the result
 * writer ends it; Google's queue (media-jobs) is only the delivery route, which can drop a job
 * (31 days' retention, a failed send). So:
 * - the media resend, at 18:00 London time when Joel's machine is on (Joel, 2026-11-07: "do the
 *   resend at 18:00 UK local time, as that is when my pc is on and will have a worker
 *   available"), its own run (modules/gcp/housekeeping.tf): every job not ended whose last send
 *   (or, if it was never sent, its writing) is over 12 hours old goes to the queue again, so a job
 *   sent the same evening isn't doubled, for at most three evenings ({@link MAX_SENDS}, {@link EVENINGS});
 * - the hand-run resend ({@link mediaResendAllTask}), its own run started only by hand: every
 *   open job goes to the queue once, for workers back after a month or more away;
 * - the tidy-up, in the nightly run: ended jobs go 30 days after they ended. While their
 *   story waits for review or is off the site because the site took it off (fn::media::job_kept),
 *   the tidy-up skips them; once that ends, the next run deletes those already over
 *   30 days. The database lets housekeeping delete only those (mediaJob's permissions,
 *   schema-04-stories.surql), so the query only picks;
 * - the nightly new check of a waiting story whose newest job gave up on our side (Part 1a), or
 *   whose video host's last notice never came.
 * Job ids are ULIDs: no personal data, so the logs carry them.
 */

/**
 * A message on `media-jobs`, or `transcribe-jobs` for a transcribe job (libs/contracts
 * worker.yaml, `MediaJob`), as api-user sends it
 * (apps/api-user bunny-webhook.ts): the job's id, which the worker answers on, its kind and its
 * Bunny video.
 */
export interface MediaJobMessage {
  jobId: string;
  kind: string;
  videoId: string;
  /**
   * The hand-run resend's trace id (LG-11 A, Joel 30 Nov 2026; {@link traceIdField}), so the
   * worker's job continues the run's trace. The evening resend runs in no event and sends none:
   * the worker starts a new trace.
   */
  traceId?: string;
}

/**
 * Puts a job on its topic ({@link routedMediaJobs}); resolves once Pub/Sub has it. `orderingKey`:
 * the story's id, so a
 * story's jobs reach the worker in order (as api-user sends them). A fake stands in for it in
 * tests.
 */
export interface MediaJobs {
  publish(job: MediaJobMessage, orderingKey: string): Promise<void>;
}

const PUBLISH_TIMEOUT_MS = 10_000;

/**
 * Pub/Sub's London endpoint, with its port: without one the client dials
 * `europe-west2-pubsub.googleapis.com:undefined`, which gRPC can't resolve, so every publish
 * waited until our time cap (until 2026-12-01).
 */
export const LONDON_PUBSUB = 'europe-west2-pubsub.googleapis.com:443';

/** The part of an ordered Pub/Sub topic {@link publishInOrder} uses. */
export type OrderedTopic = Pick<Topic, 'publishMessage' | 'resumePublishing'>;

/**
 * Publishes `job` under `orderingKey`, failing after `ms`. A failed publish pauses its key in the
 * client, so the key is resumed when it fails or times out. A publish we stopped waiting for that
 * fails later resumes nothing: by then the key's queue may be a newer publish's, and resuming
 * that one would let the story's next job go out beside it, out of order.
 */
export async function publishInOrder(
  topic: OrderedTopic,
  job: MediaJobMessage,
  orderingKey: string,
  ms: number,
): Promise<void> {
  const sent = topic.publishMessage({
    json: job,
    orderingKey,
    // The request's trace id, so the job can be followed.
    attributes: traceAttributes(),
  });
  try {
    await withTimeout(sent, ms, 'Publishing to Pub/Sub');
  } catch (err) {
    // The next evening sends it again.
    topic.resumePublishing(orderingKey);
    throw err;
  }
}

/** The topics the resends send to (config.ts): media-jobs, and transcribe-jobs (TC9). */
export interface MediaJobTopics {
  media: string;
  transcribe: string;
}

/**
 * Sends each job on its kind's topic (TC9): a transcribe job on `transcribe`, which only workers
 * with transcription on pull, every other kind on `media`, so a resent transcribe job never
 * reaches a worker with transcription off.
 */
export function routedMediaJobs(
  media: OrderedTopic,
  transcribe: OrderedTopic,
  ms = PUBLISH_TIMEOUT_MS,
): MediaJobs {
  return {
    publish: (job, orderingKey) =>
      publishInOrder(
        job.kind === 'transcribe' ? transcribe : media,
        job,
        orderingKey,
        ms,
      ),
  };
}

/** Both topics on Pub/Sub's London endpoint (UK data: the message never leaves London). */
export function pubsubMediaJobs(
  project: string,
  topics: MediaJobTopics,
): MediaJobs {
  const pubsub = new PubSub({ projectId: project, apiEndpoint: LONDON_PUBSUB });
  const ordered = (name: string) =>
    pubsub.topic(name, { batching: { maxMessages: 1 }, messageOrdering: true });
  return routedMediaJobs(ordered(topics.media), ordered(topics.transcribe));
}

/** How long after its last send a job not yet ended is sent again. */
export const RESEND_AFTER = '12h';
/**
 * The retries rule, kind 2 (Joel, 2026-11-27, "cap at 3 evenings"): a job goes to the
 * queue at most this many times, its first send and three evenings' resends (`sends`, which
 * counts both, but only sends that reached the queue).
 */
export const MAX_SENDS = 1 + MAX_TRIES;
/**
 * The same three evenings by the job's age, so a failed publish, or a first send that never
 * happened, still uses up an evening. The run is at 18:00 London time each day and sends a job 12
 * hours after its last send or its writing, so a job's first evening is the first 18:00 over 12
 * hours after it was written, and its evenings are that one and the next two London calendar
 * evenings. They are counted as calendar evenings ({@link eveningsBefore}), not as hours: across
 * a clock change two evenings are 23 or 25 hours apart, and an hour count would give a job a
 * fourth evening or take its third. The run's evening ({@link resendEvening}, 18:00 that day) is
 * what counts, not when the run started, so a run that starts late neither loses a job's third
 * evening nor gives a job a fourth.
 *
 * The shared ERROR line is written once the job's last allowed send has been made (published and
 * recorded), or when a send fails on the job's last evening by age (no later evening picks it
 * up). A last send by count that fails is tried again the next evening, which writes the line. A
 * manual rerun the same evening repeats the line only for a job whose last send failed in the
 * first run (nothing stored says the line was written). If the job stays unanswered, the
 * moderators' list shows "Can't be reviewed yet: a problem on our side"
 * (fn::media::our_problem's `unanswered`, which holds the same 4 sends, and 84 hours and 12 hours).
 * That flag is an elapsed rule on purpose, not a second copy of these evenings (Joel, 2026-11-28,
 * dates-and-times.html DT-2 A): 84 hours lands close to the third evening, and can be up to an
 * hour off it when the evenings cross a clock change. It only changes what the moderators' list
 * shows. If the worker answers later (Pub/Sub keeps the message 31 days), the job ends as usual.
 */
const EVENINGS = MAX_TRIES;

/**
 * The evening a run belongs to: the latest 18:00 London time at or before `now` (the London
 * evening sum is shared with the media worker: `londonEvening`, @heisreal/logging). A run started
 * at 18:07 belongs to that 18:00; a manual run at 10:00 to the evening before (as a late rerun
 * of it).
 */
export function resendEvening(now: Date): Date {
  const at = now.getTime();
  const today = londonEvening(at);
  return new Date(today <= at ? today : londonEvening(at, -1));
}

/** The 18:00 London time `days` calendar days before `evening` (itself an 18:00). */
function eveningsBefore(evening: Date, days: number): Date {
  return new Date(londonEvening(evening.getTime(), -days));
}

const HOUR_MS = 60 * 60 * 1000;
/** {@link RESEND_AFTER} in milliseconds. */
const RESEND_AFTER_MS = 12 * HOUR_MS;

/** How long an ended job is kept; the table's delete permission says the same. */
const KEEP_ENDED = '30d';
/** Ended jobs are tiny rows: a run deletes up to this many times maxDeletions of them. */
const JOBS_PER_DELETION = 20;

interface DueJob extends OpenJob {
  /** This is the job's last allowed send (by count or by age). */
  last: boolean;
  /** This is the job's last evening by age: no later run sends it, even if this send fails. */
  final: boolean;
}

/**
 * The longest-waiting jobs to send again, oldest first (so a story's stay in order). Every time is
 * counted to `$evening`, the evening the run belongs to ({@link resendEvening}), never to when it
 * started. `$overAt`: a job written before it had its last evening before this one; `$finalAt`: a
 * job written before it (and not before `$overAt`) has its last evening now ({@link dueTimes}).
 */
const DUE = `LET $evening = <datetime> $eveningAt;
  LET $final = <datetime> $finalAt;
  SELECT record::id(id) AS job, kind, record::id(file) AS video,
    record::id(file.story) AS story, queuedAt,
    sends + 1 >= ${MAX_SENDS} OR queuedAt < $final AS last,
    queuedAt < $final AS final
  FROM mediaJob WHERE doneAt = NONE AND sends < ${MAX_SENDS}
    AND queuedAt >= <datetime> $overAt
    AND (sentAt ?? queuedAt) < $evening - ${RESEND_AFTER}
  ORDER BY queuedAt ASC LIMIT $limit`;

/**
 * The run's evening and the two age limits, by London calendar evenings. A job's first evening is
 * the first one over 12 hours after it was written, so it is still in its {@link EVENINGS}
 * evenings if written no earlier than 12 hours before the evening {@link EVENINGS} days back, and
 * in its last if written before 12 hours before the evening {@link EVENINGS} - 1 days back.
 */
export function dueTimes(now: Date) {
  const evening = resendEvening(now);
  const before = (days: number) =>
    new Date(
      eveningsBefore(evening, days).getTime() - RESEND_AFTER_MS,
    ).toISOString();
  return {
    eveningAt: evening.toISOString(),
    overAt: before(EVENINGS),
    finalAt: before(EVENINGS - 1),
  };
}

/** Records an evening resend, only if the job is still open. */
const RESENT = `UPDATE type::record('mediaJob', $job)
  SET sentAt = time::now(), sends += 1, reasons = array::union(reasons, ['resent'])
  WHERE doneAt = NONE RETURN NONE`;

/**
 * Records a hand-run send, only if the job is still open: only the reason `resent` (why the job
 * went to the queue again), never `sentAt` or `sends` (CWA-32, Joel 2026-12-06: "CWA-32 B";
 * CWA-40, Joel 2026-12-07: "we want to track jobs that are our problem even while they are in
 * the process of being resolved"). So the evening resend and the moderators' "a problem on our
 * side" (fn::media::our_problem's `unanswered`) read the job as if the run never happened: the
 * mark stays, and a job the next 18:00 resend would send anyway is sent then too, even a few
 * hours after this run (a harmless duplicate). The run's wide event lists every send.
 */
const RESENT_BY_HAND = `UPDATE type::record('mediaJob', $job)
  SET reasons = array::union(reasons, ['resent'])
  WHERE doneAt = NONE RETURN NONE`;

/** An open job as a resend sends it. */
interface OpenJob {
  job: string;
  kind: string;
  video: string;
  story: string;
}

/**
 * Sends `j` to the queue, then records the send with `record` ({@link RESENT} or
 * {@link RESENT_BY_HAND}). Inside a wide event (the
 * hand-run resend's) the message carries the event's `traceId` (Dapr drops message attributes,
 * so the worker reads it from the body), the publish is timed as `external.pubsub` and the write
 * as `db`. Outside one (the evening resend) the message has no `traceId`.
 */
async function sendAgain(
  db: TaskContext['db'],
  mediaJobs: MediaJobs,
  j: OpenJob,
  record: string,
): Promise<void> {
  await timeExternal(
    'pubsub',
    () =>
      mediaJobs.publish(
        { jobId: j.job, kind: j.kind, videoId: j.video, ...traceIdField() },
        j.story,
      ),
    'publish',
  );
  await retryOnConflict(() => runQuery(db, record, { job: j.job }), {
    record: `mediaJob:${j.job}`,
  });
}

export const mediaResendTask: Task = {
  name: 'media-resend',
  async run(ctx): Promise<TaskResult> {
    if (!ctx.mediaJobs) throw new Error('The media job topics are not set');
    const found = (
      await runQuery(ctx.db, DUE, {
        ...dueTimes(ctx.now),
        limit: ctx.maxDeletions + 1,
      })
    ).at(-1) as DueJob[] | undefined;
    const due = (found ?? []).slice(0, ctx.maxDeletions);
    const result: TaskResult = {
      selected: due.map((j) => j.job),
      deleted: [],
      failed: [],
      more: (found ?? []).length > ctx.maxDeletions,
    };
    if (ctx.dryRun) return result;
    for (const j of due) {
      const gaveUp = () =>
        writeRetryLimit({
          what: 'media_job_resend',
          id: j.job,
          tries: MAX_SENDS,
          then: 'gave_up',
        });
      try {
        await sendAgain(ctx.db, ctx.mediaJobs, j, RESENT);
        result.deleted.push(j.job);
        if (j.last) gaveUp();
      } catch {
        // Not sent, or sent but not recorded: the next evening sends it (again), unless this
        // was its last evening by age.
        result.failed.push(j.job);
        if (j.final) gaveUp();
      }
    }
    return result;
  },
};

/**
 * One page of open jobs, oldest first (so a story's jobs stay in order), after the job written at
 * `$afterAt` with id `$afterJob`. A send changes neither, so the pages hold still while the run
 * records its sends. ULIDs compare as strings in the order they were made.
 */
const OPEN_PAGE = `SELECT record::id(id) AS job, kind, record::id(file) AS video,
    record::id(file.story) AS story, queuedAt, <string> queuedAt AS at
  FROM mediaJob WHERE doneAt = NONE
    AND (queuedAt > <datetime> $afterAt
      OR (queuedAt = <datetime> $afterAt AND record::id(id) > $afterJob))
  ORDER BY queuedAt ASC, job ASC LIMIT $limit`;

/** Before every job's writing: the first page starts here. */
const BEFORE_ALL = '1970-01-01T00:00:00Z';

/**
 * The hand-run resend (CWA-7, Joel 2026-12-05: "CWA-7 C make sure this is well document and
 * accessible for agents to execute"): every open job goes to the queue once, whatever its
 * `sends` or age, leaving its `sentAt` and `sends` as they were ({@link RESENT_BY_HAND}). For
 * when the workers were away so long that Pub/Sub's copies (kept 31 days) are gone and the
 * evening resend's three evenings are over. No trigger starts it (modules/gcp/housekeeping.tf); a person or an agent does, by the
 * steps in docs/runbooks/media.md.
 *
 * It sends every open job in one run, a page of `maxDeletions` at a time, never stopping at
 * `maxDeletions`: a second run would send the first page again rather than the rest. It writes one wide event ({@link resendAllEvent}) and no
 * retry_limit line of its own: it is no retry, nothing runs it again by itself, and the worker
 * and the result writer take a second copy of a job as they take any redelivery. A database
 * conflict that outlasts its three tries still writes the shared `conflicting_save` line.
 */
export const mediaResendAllTask: Task = {
  name: 'media-resend-all',
  ownEvent: true,
  async run(ctx): Promise<TaskResult> {
    const result: TaskResult = {
      selected: [],
      deleted: [],
      failed: [],
      more: false,
    };
    const event = startEvent('job', 'housekeeping');
    event.set({ job: { name: 'media-resend-all' } });
    try {
      await runWithEvent(event, () => resendAll(ctx, result));
      if (result.failed.length) {
        event.fail({
          type: 'media_job_send',
          code: 'some_sends_failed',
          retriable: true,
        });
      } else event.setOutcome('ok');
      return result;
    } catch (err) {
      event.fail({
        type: err instanceof Error ? err.name : 'Error',
        code: 'stopped',
        retriable: true,
      });
      writeErrorLine(err, { ref: event.ref, traceId: event.traceId });
      throw err;
    } finally {
      resendAllEvent(event, ctx, result);
    }
  },
};

/** Sends every open job, page by page, into `result` (so a throw keeps what was done). */
async function resendAll(ctx: TaskContext, result: TaskResult): Promise<void> {
  if (!ctx.mediaJobs) throw new Error('The media job topics are not set');
  let after = { afterAt: BEFORE_ALL, afterJob: '' };
  for (;;) {
    const page = ((
      await runQuery(ctx.db, OPEN_PAGE, { ...after, limit: ctx.maxDeletions })
    ).at(-1) ?? []) as (OpenJob & { at: string })[];
    for (const j of page) {
      // A page that didn't move on would send the same jobs until the Job's time limit.
      if (result.selected.includes(j.job)) {
        throw new Error(`The open jobs' pages repeated job ${j.job}`);
      }
      result.selected.push(j.job);
      if (ctx.dryRun) continue;
      try {
        await sendAgain(ctx.db, ctx.mediaJobs, j, RESENT_BY_HAND);
        result.deleted.push(j.job);
      } catch {
        // Not sent, or sent but not recorded: running it again sends it (again).
        result.failed.push(j.job);
      }
    }
    const last = page.at(-1);
    if (!last || page.length < ctx.maxDeletions) return;
    after = { afterAt: last.at, afterJob: last.job };
  }
}

/**
 * Ids listed on the event at most: more would risk a line over Google's 256 KB limit (a ULID
 * takes about 29 bytes), which would lose the whole event. Past it the counts stand alone.
 */
export const MAX_IDS_LOGGED = 1000;

/**
 * Writes the hand-run resend's one wide event (`event: "job"`, `job.name: media-resend-all`):
 * its `ref`, `job.duration_ms`, the database's and Pub/Sub's timings (`db`, `external.pubsub`),
 * the outcome (`ok`; `error` when a send failed or the run stopped, with `error.type`/`code`),
 * and the same counts as every other chore's line (`task`, `dryRun`, `selected`, `deleted` = sent,
 * `failed`, `more`, `ids`, `failedIds`).
 */
function resendAllEvent(
  event: WideEvent,
  ctx: TaskContext,
  r: TaskResult,
): void {
  const ids = ctx.dryRun ? r.selected : r.deleted;
  event.set({
    task: 'media-resend-all',
    dryRun: ctx.dryRun,
    selected: r.selected.length,
    deleted: r.deleted.length,
    failed: r.failed.length,
    more: r.more,
    ...(ids.length <= MAX_IDS_LOGGED ? { ids } : {}),
    ...(r.failed.length && r.failed.length <= MAX_IDS_LOGGED
      ? { failedIds: r.failed }
      : {}),
  });
  const how = ctx.dryRun
    ? `dry run, ${r.selected.length} open, none sent`
    : `sent ${r.deleted.length} of ${r.selected.length} open, ${r.failed.length} failed`;
  const stopped =
    event.get('error.code') === 'stopped' ? ', stopped by an error' : '';
  event.message(
    `media-resend-all: ${how}${stopped} in ${event.elapsedMs()} ms`,
  );
  event.write();
}

/**
 * How long after a file's newest job ended its next notice counts as lost: Bunny tries a notice
 * again for about 4 hours (docs/runbooks/media.md, "Media ready").
 */
const NOTICE_OVERDUE = '4h';

/**
 * What makes the file `$f` due, for finding it and again when its check opens. `KEEPS`: it is still
 * its story's file, and the story still waits or was taken off by the system. `LET_JOBS` and
 * `OVERDUE`: its newest job ended in an answer over {@link NOTICE_OVERDUE} ago, with none open.
 */
const KEEPS = `$f.story.mediaFile = $f AND fn::story::keeps_media_jobs($f.story)`;
const LET_JOBS = `LET $jobs = (SELECT outcome, doneAt, queuedAt FROM mediaJob WHERE file = $f
      AND kind != 'transcribe' ORDER BY queuedAt DESC);`;
const OVERDUE = `($jobs != [] AND $jobs.all(|$j| $j.doneAt != NONE)
      AND $jobs[0].outcome != 'gave_up' AND $jobs[0].doneAt < time::now() - ${NOTICE_OVERDUE})`;

/**
 * Part 1a (Joel, 2026-11-10): the video or audio files of stories waiting for review, or taken off
 * the site by the system (Joel, 2026-11-14; fn::story::keeps_media_jobs), whose
 * newest job gave up for a reason of ours (never Bunny's final failure: that file is failed and
 * its story went back to its owner), with no job open, that have given up at most
 * fn::media::nightly_retries() (3) times: the database's fn::media::our_problem decides. Found
 * from the jobs that gave up (few, and kept while they count), the longest-stuck first; the file
 * must still be its story's video or audio. Housekeeping never reads a waiting story's status
 * entry (block list), so fn::story::waiting tells it. A story a moderator hid isn't re-checked.
 *
 * After them, the same stories' files still `processing` whose newest job ended in an answer over
 * {@link NOTICE_OVERDUE} ago, with none open (`unheard`): Bunny was still encoding, or its picture
 * video never came, and no later notice opened a job. Such a check is no retry of a failure: it
 * counts as no give-up, so it is never the file's last. The one asked about longest ago goes first,
 * so a file Bunny never finishes can't keep the others out of a full night's list.
 */
const OUR_GIVE_UPS = `LET $gaveUp = array::distinct((SELECT file, doneAt FROM mediaJob
    WHERE outcome = 'gave_up' ORDER BY doneAt ASC).file)
  .filter(|$f| ${KEEPS} AND fn::media::our_problem($f).retry)
  .map(|$f| {
    video: record::id($f),
    last: array::len(SELECT VALUE id FROM mediaJob WHERE file = $f AND outcome = 'gave_up')
      >= fn::media::nightly_retries()
  });
  LET $unheard = (SELECT VALUE id FROM storyFile WHERE processing = 'processing'
      AND format IN ['video', 'audio'] AND story.mediaFile = id)
  .filter(|$f| ${KEEPS})
  .map(|$f| {
    ${LET_JOBS}
    RETURN { video: record::id($f), last: false, asked: $jobs[0].doneAt, due: ${OVERDUE} };
  })
  .filter(|$u| $u.due);
  RETURN array::concat($gaveUp, (SELECT * FROM $unheard ORDER BY asked ASC)).slice(0, $limit);`;

/**
 * Opens the check, unless the file is no longer due: its owner may have started editing, or another
 * check may have opened or answered, since {@link OUR_GIVE_UPS} found it. One transaction; the job's
 * write is serialised with every other write for that person (mediaJob_rules).
 */
const OPEN_IF_DUE = `BEGIN TRANSACTION;
  LET $f = type::record('storyFile', $video);
  ${LET_JOBS}
  LET $due = ${KEEPS} AND (fn::media::our_problem($f).retry
    OR ((SELECT VALUE processing FROM ONLY $f) = 'processing' AND ${OVERDUE}));
  LET $opened = IF $due { fn::media::queue_job($f, 'check', 'resent') };
  RETURN $opened != NONE;
  COMMIT TRANSACTION;`;

/**
 * Our own give-ups on a waiting story (Part 1a; Joel, 2026-11-10): "the nightly housekeeping opens
 * a new check for a waiting story whose newest check gave up, for up to 3 nights"; one whose last
 * notice was lost, each night until it is answered (REQ-MOD-168); and the same
 * for a published story the site took off itself (2026-11-14), which stays off the site
 * after the third night while its owner keeps seeing "We're fixing your video". It opens a
 * check of the story's file (reason `resent`, the only job housekeeping may open) and sends
 * nothing: the 18:00 resend sends it that evening. For an audio file still without its picture
 * video, the check's ready answer opens the render again. After the third night the moderation
 * queue shows "Can't be reviewed yet: a problem on our side"; the person keeps seeing "Waiting for
 * review".
 */
export const ourGiveUpsTask: Task = {
  name: 'media-retry',
  async run(ctx): Promise<TaskResult> {
    const found = (
      await runQuery(ctx.db, OUR_GIVE_UPS, { limit: ctx.maxDeletions + 1 })
    ).at(-1) as { video: string; last: boolean }[] | undefined;
    const picked = (found ?? []).slice(0, ctx.maxDeletions);
    const selected = picked.map((f) => f.video);
    const result: TaskResult = {
      selected,
      deleted: [],
      failed: [],
      more: (found ?? []).length > ctx.maxDeletions,
    };
    if (ctx.dryRun) return result;
    for (const { video, last } of picked) {
      try {
        const results = await retryOnConflict(
          () => runQuery(ctx.db, OPEN_IF_DUE, { video }),
          { record: `storyFile:${video}` },
        );
        if (!results.includes(true)) continue;
        result.deleted.push(video);
        // This night's check is the file's last (its third nightly retry): the shared ERROR
        // line says so once it is open. A rerun the same night doesn't pick the file again (it
        // has an open job); a failed open is tried again the next night, which writes the line.
        if (last) {
          writeRetryLimit({
            what: 'media_nightly_retry',
            id: video,
            tries: 1 + MAX_TRIES,
            then: 'gave_up',
          });
        }
      } catch {
        result.failed.push(video);
      }
    }
    return result;
  },
};

/**
 * The longest-ended jobs' ids, at most `limit`, skipping those fn::media::job_kept keeps (Part 1a:
 * a story's jobs while it waits for review or is off the site because the site took it off;
 * the table's delete permission says the same).
 */
async function endedJobs(
  ctx: Pick<TaskContext, 'db'>,
  limit: number,
): Promise<string[]> {
  const [ids] = (await runQuery(
    ctx.db,
    `SELECT VALUE record::id(id) FROM mediaJob
       WHERE doneAt != NONE AND doneAt <= time::now() - ${KEEP_ENDED}
         AND !fn::media::job_kept(file)
       ORDER BY doneAt ASC LIMIT $limit`,
    { limit },
  )) as [string[]];
  return ids ?? [];
}

export const oldMediaJobsTask: Task = {
  name: 'old-media-jobs',
  async run(ctx): Promise<TaskResult> {
    const max = ctx.maxDeletions * JOBS_PER_DELETION;
    const found = await endedJobs(ctx, max + 1);
    const selected = found.slice(0, max);
    const result: TaskResult = {
      selected,
      deleted: [],
      failed: [],
      more: found.length > max,
    };
    if (ctx.dryRun) return result;
    for (let i = 0; i < selected.length; i += ctx.maxDeletions) {
      const batch = selected.slice(i, i + ctx.maxDeletions);
      try {
        const results = await runQuery(
          ctx.db,
          `DELETE $ids.map(|$id| type::record('mediaJob', $id))
             WHERE doneAt != NONE AND doneAt <= time::now() - ${KEEP_ENDED}
               AND !fn::media::job_kept(file) RETURN VALUE record::id($before.id)`,
          { ids: batch },
        );
        result.deleted.push(
          ...((results.at(-1) as string[] | undefined) ?? []),
        );
      } catch {
        result.failed.push(...batch);
      }
    }
    return result;
  },
};
