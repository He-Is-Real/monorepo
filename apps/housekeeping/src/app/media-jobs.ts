import { PubSub } from '@google-cloud/pubsub';
import { MAX_TRIES } from '@heisreal/logging';
import { traceAttributes, writeRetryLimit } from '@heisreal/logging/event';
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
 * - the tidy-up, in the nightly run: ended jobs go 30 days after they ended. While their
 *   story waits for review or is off the site because the site took it off (fn::media::job_kept),
 *   the tidy-up skips them; once that ends, the next run deletes those already over
 *   30 days. The database lets housekeeping delete only those (mediaJob's permissions,
 *   schema-04-stories.surql), so the query only picks;
 * - the nightly new check of a waiting story whose newest job gave up on our side (Part 1a).
 * Job ids are ULIDs: no personal data, so the logs carry them.
 */

/**
 * A message on `media-jobs` (libs/contracts worker.yaml, `MediaJob`), as api-user sends it
 * (apps/api-user bunny-webhook.ts): the job's id, which the worker answers on, its kind and its
 * Bunny video.
 */
export interface MediaJobMessage {
  jobId: string;
  kind: string;
  videoId: string;
}

/**
 * Puts a job on `media-jobs`; resolves once Pub/Sub has it. `orderingKey`: the story's id, so a
 * story's jobs reach the worker in order (as api-user sends them). A fake stands in for it in
 * tests.
 */
export interface MediaJobs {
  publish(job: MediaJobMessage, orderingKey: string): Promise<void>;
}

const PUBLISH_TIMEOUT_MS = 10_000;

/** `topic` on Pub/Sub's London endpoint (UK data: the message never leaves London). */
export function pubsubMediaJobs(project: string, topic: string): MediaJobs {
  const publisher = new PubSub({
    projectId: project,
    apiEndpoint: 'europe-west2-pubsub.googleapis.com',
  }).topic(topic, { batching: { maxMessages: 1 }, messageOrdering: true });
  return {
    async publish(job, orderingKey) {
      try {
        await withTimeout(
          publisher.publishMessage({
            json: job,
            orderingKey,
            // The request's trace id, so the job can be followed.
            attributes: traceAttributes(),
          }),
          PUBLISH_TIMEOUT_MS,
          'Publishing to Pub/Sub',
        );
      } catch (err) {
        // A failed publish pauses its key in the client; the next evening sends it again.
        publisher.resumePublishing(orderingKey);
        throw err;
      }
    },
  };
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
 * (fn::media::our_problem's `unanswered`, which holds the same 4 sends, and 84 hours and 12 hours
 * as plain hours: off by an hour only for a job whose evenings cross a clock change). If the
 * worker answers later (Pub/Sub keeps the message 31 days), the job ends as usual.
 */
const EVENINGS = MAX_TRIES;

/**
 * The evening resend's hour, London time (housekeeping.tf, `media_resend_schedule` "0 18 * * *"
 * in Europe/London; the media worker's RESEND_HOUR_LONDON). Change all three together.
 */
const RESEND_HOUR_LONDON = 18;

const londonParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

/** London's wall-clock time at `ms`, read as if it were UTC (so the difference is the offset). */
function londonWallClock(ms: number): number {
  const p = Object.fromEntries(
    londonParts.formatToParts(ms).map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * 18:00 London time on the London calendar day `day` (a UTC date's year, month and day, which
 * may overflow: Date.UTC carries it). 18:00 never falls in a clock change (those are at 01:00
 * UTC), so the offset read at that day's 18:00 is exact.
 */
function eveningOn(year: number, month: number, day: number): number {
  const wallEvening = Date.UTC(year, month, day, RESEND_HOUR_LONDON);
  return wallEvening - (londonWallClock(wallEvening) - wallEvening);
}

/**
 * The evening a run belongs to: the latest 18:00 London time at or before `now`. A run started at
 * 18:07 belongs to that 18:00; a manual run at 10:00 to the evening before (as a late rerun of
 * it).
 */
export function resendEvening(now: Date): Date {
  const at = now.getTime();
  const wall = new Date(londonWallClock(at));
  for (let day = 0; ; day--) {
    const evening = eveningOn(
      wall.getUTCFullYear(),
      wall.getUTCMonth(),
      wall.getUTCDate() + day,
    );
    if (evening <= at) return new Date(evening);
  }
}

/** The 18:00 London time `days` calendar days before `evening` (itself an 18:00). */
function eveningsBefore(evening: Date, days: number): Date {
  const wall = new Date(londonWallClock(evening.getTime()));
  return new Date(
    eveningOn(
      wall.getUTCFullYear(),
      wall.getUTCMonth(),
      wall.getUTCDate() - days,
    ),
  );
}

const HOUR_MS = 60 * 60 * 1000;
/** {@link RESEND_AFTER} in milliseconds. */
const RESEND_AFTER_MS = 12 * HOUR_MS;

/** How long an ended job is kept; the table's delete permission says the same. */
const KEEP_ENDED = '30d';
/** Ended jobs are tiny rows: a run deletes up to this many times maxDeletions of them. */
const JOBS_PER_DELETION = 20;

interface DueJob {
  job: string;
  kind: string;
  video: string;
  story: string;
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

/** Records a resend, only if the job is still open. */
const RESENT = `UPDATE type::record('mediaJob', $job)
  SET sentAt = time::now(), sends += 1, reasons = array::union(reasons, ['resent'])
  WHERE doneAt = NONE RETURN NONE`;

export const mediaResendTask: Task = {
  name: 'media-resend',
  async run(ctx): Promise<TaskResult> {
    if (!ctx.mediaJobs) throw new Error('The media-jobs topic is not set');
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
        await ctx.mediaJobs.publish(
          { jobId: j.job, kind: j.kind, videoId: j.video },
          j.story,
        );
        await retryOnConflict(() => runQuery(ctx.db, RESENT, { job: j.job }), {
          record: `mediaJob:${j.job}`,
        });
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
 * Part 1a (Joel, 2026-11-10): the video or audio files of stories waiting for review, or taken off
 * the site by the system (Joel, 2026-11-14; fn::story::keeps_media_jobs), whose
 * newest job gave up for a reason of ours (never Bunny's final failure: that file is failed and
 * its story went back to its owner), with no job open, that have given up at most
 * fn::media::nightly_retries() (3) times: the database's fn::media::our_problem decides. Found
 * from the jobs that gave up (few, and kept while they count), the longest-stuck first; the file
 * must still be its story's video or audio. Housekeeping never reads a waiting story's status
 * entry (block list), so fn::story::waiting tells it. A story a moderator hid isn't re-checked.
 */
const OUR_GIVE_UPS = `LET $files = array::distinct((SELECT file, doneAt FROM mediaJob
    WHERE outcome = 'gave_up' ORDER BY doneAt ASC).file);
  RETURN $files.filter(|$f| $f.story.mediaFile = $f
      AND fn::story::keeps_media_jobs($f.story)
      AND fn::media::our_problem($f).retry)
    .slice(0, $limit).map(|$f| {
      video: record::id($f),
      last: array::len(SELECT VALUE id FROM mediaJob WHERE file = $f AND outcome = 'gave_up')
        >= fn::media::nightly_retries()
    });`;

/**
 * Our own give-ups on a waiting story (Part 1a; Joel, 2026-11-10): "the nightly housekeeping opens
 * a new check for a waiting story whose newest check gave up, for up to 3 nights"; and the same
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
        await retryOnConflict(
          () =>
            runQuery(
              ctx.db,
              `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'resent')`,
              { video },
            ),
          { record: `storyFile:${video}` },
        );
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
               AND !fn::media::job_kept(file) RETURN BEFORE`,
          { ids: batch },
        );
        result.deleted.push(
          ...((results.at(-1) as { id: unknown }[]) ?? []).map((r) =>
            String(r.id).replace(/^mediaJob:/, ''),
          ),
        );
      } catch {
        result.failed.push(...batch);
      }
    }
    return result;
  },
};
