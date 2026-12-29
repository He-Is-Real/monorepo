import { randomUUID } from 'node:crypto';
import { PubSub } from '@google-cloud/pubsub';
import { addLogSink, unlistedLogFields } from '@heisreal/logging';
import {
  agreeAll,
  loadApproval,
  createPeople,
  grantUpload,
  rows,
  run,
  TestDatabase,
  trustSubmitters,
} from '@heisreal/database/integration-testing';
import type { Surreal } from 'surrealdb';
import { RUNS } from '../src/app/chores';
import { housekeepingConfig, RefusedError } from '../src/app/config';
import {
  dueTimes,
  LONDON_PUBSUB,
  type MediaJobMessage,
  type MediaJobs,
  type OrderedTopic,
  publishInOrder,
  resendEvening,
  routedMediaJobs,
} from '../src/app/media-jobs';
import { runTasks, type Task, type TaskContext } from '../src/app/tasks';

/** Google's media-jobs queue, in memory: what was sent, in order. */
class FakeQueue implements MediaJobs {
  sent: { job: MediaJobMessage; orderingKey: string }[] = [];
  failing = false;
  async publish(job: MediaJobMessage, orderingKey: string) {
    if (this.failing) throw new Error('14 UNAVAILABLE');
    this.sent.push({ job, orderingKey });
  }
}

/**
 * The media job table's chores (Joel, 2026-11-07), against a real SurrealDB as
 * service:housekeeping: the 18:00 run sends every unfinished job last sent over 12 hours ago
 * again, in the same message api-user sends, and records it; the nightly run never resends, and
 * deletes ended jobs 30 days after they ended.
 */
describe('housekeeping: media jobs', () => {
  let t: TestDatabase;
  let migrator: Surreal;
  let apiUser: Surreal;
  let housekeeping: Surreal;
  let pat: Surreal;
  let queue: FakeQueue;
  /**
   * The test's one clock: fixtures count to its evening and every sweep runs at it, so a test
   * that starts just before 18:00 London time and sweeps just after reads the same.
   */
  let now: Date;
  const logs: Record<string, unknown>[] = [];
  let n = 0;

  /** A video draft of pat's with an open check job (api-user's write): its ids. */
  const openJob = async () => {
    const story = `hk_${++n}`;
    const video = randomUUID();
    await run(
      pat,
      `CREATE type::record('story', $story) CONTENT { themeRefs: [theme:common],
         submitter: $auth, slug: $story, title: 'A story',
         primaryFormat: 'video' }`,
      { story },
    );
    expect(
      await grantUpload(apiUser, { video, story, person: 'pat', version: 1 }),
    ).toMatchObject({ ok: true });
    const [queued] = await rows<{ job: string }>(
      apiUser,
      `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
      { video },
    );
    return { job: queued.job, story, video };
  };
  /**
   * As api-user records its send, `ago` (a SurrealQL duration) before the evening a run started
   * now belongs to (the resend counts every time to it, not to the clock), so these tests read
   * the same at any time of day.
   */
  const sent = (job: string, ago: string) =>
    run(
      migrator,
      `UPDATE type::record('mediaJob', $job) SET sends += 1,
         sentAt = <datetime> $evening - <duration> $ago`,
      { job, ago, evening: resendEvening(now).toISOString() },
    );
  /** As the result writer ends it (`ago` ago: only a system user may say when). */
  const ended = (
    job: string,
    outcome: string,
    ago = '0s',
    errorType = 'worker_error',
  ) =>
    run(
      migrator,
      `UPDATE type::record('mediaJob', $job) SET outcome = $outcome,
         doneAt = time::now() - <duration> $ago,
         errorType = IF $outcome = 'gave_up' { $errorType }`,
      { job, outcome, ago, errorType },
    );
  const job = async (id: string) =>
    (
      await rows<{
        sends: number;
        reasons: string[];
        sentRecently: boolean;
        sentAt: string;
      }>(
        migrator,
        `SELECT sends, reasons, sentAt > time::now() - 1m AS sentRecently,
           <string> sentAt AS sentAt
         FROM ONLY type::record('mediaJob', $id)`,
        { id },
      )
    )[0];
  const sweep = (chores: readonly Task[], over: Partial<TaskContext> = {}) =>
    runTasks(
      chores,
      {
        db: housekeeping,
        stream: null,
        mediaJobs: queue,
        dryRun: false,
        maxDeletions: 50,
        now,
        ...over,
      },
      (entry) => logs.push(entry),
    );
  const lastLog = (task: string) =>
    [...logs].reverse().find((l) => l['task'] === task);
  /** Every entry written to stdout (wide events, retry_limit and error lines). */
  const written: Record<string, unknown>[] = [];
  /** The hand-run resend's wide events `work` writes. */
  const resendAllEvents = async (work: () => Promise<unknown>) => {
    const before = written.length;
    await work();
    return written
      .slice(before)
      .filter(
        (e) =>
          e['event'] === 'job' &&
          (e['job'] as { name?: string } | undefined)?.name ===
            'media-resend-all',
      );
  };
  /** The shared "tries ran out" lines (the retries rule) `work` writes. */
  const retryLimits = async (work: () => Promise<unknown>) => {
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      await work();
      return errors.mock.calls
        .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
        .filter((l) => l['event'] === 'retry_limit')
        .map((l) => l['retry']);
    } finally {
      errors.mockRestore();
    }
  };

  beforeAll(async () => {
    t = await TestDatabase.create();
    migrator = await t.migrator();
    apiUser = await t.service('api_user');
    housekeeping = await t.service('housekeeping');
    await createPeople(t, { pat: 'user_pat', moderator: 'user_mod' });
    await trustSubmitters(t, 'pat');
    // More drafts and uploads than a person may have at once: not what's tested here.
    await run(
      migrator,
      `UPDATE submitterLimits:pat SET openDraftsMax = 100, uploadRequestsPerHour = 100,
         uploadsPer7Days = 100`,
    );
    pat = await t.person('user_pat');
    await agreeAll(pat);
  });
  beforeEach(() => {
    queue = new FakeQueue();
    now = new Date();
  });
  let removeSink: () => void = () => undefined;
  beforeAll(() => {
    removeSink = addLogSink({ write: (_, e) => void written.push(e) });
  });
  afterAll(() => {
    removeSink();
    return t?.close();
  });

  describe('the 18:00 resend', () => {
    it('counts a run to its evening: 18:00 London time that day, or the day before', () => {
      const at = (iso: string) => resendEvening(new Date(iso)).toISOString();
      // Winter (GMT): a run 7 minutes late, and a manual run the next morning.
      expect(at('2026-11-28T18:07:00Z')).toBe('2026-11-28T18:00:00.000Z');
      expect(at('2026-11-29T10:00:00Z')).toBe('2026-11-28T18:00:00.000Z');
      // Summer (BST): 18:00 in London is 17:00 UTC.
      expect(at('2026-07-01T17:00:00Z')).toBe('2026-07-01T17:00:00.000Z');
      expect(at('2026-07-01T16:59:59Z')).toBe('2026-06-30T17:00:00.000Z');
      // Across the autumn clock change (25 October 2026).
      expect(at('2026-10-25T12:00:00Z')).toBe('2026-10-24T17:00:00.000Z');
    });

    // A job's evenings are London calendar evenings: across a clock change two 18:00s are 23 or
    // 25 hours apart, which must give no job a fourth evening and take no job's third.
    it('gives a never-sent job three evenings and one last one across both clock changes', () => {
      const hour = 60 * 60 * 1000;
      const evenings = (queuedAt: number) => {
        const out: { evening: string; final: boolean }[] = [];
        // A run 7 minutes late each evening, for six evenings after the job was written.
        let evening = resendEvening(new Date(queuedAt)).getTime();
        for (let k = 0; k < 7; k++) {
          const t = dueTimes(new Date(evening + 7 * 60 * 1000));
          // The resend's conditions on a job never sent (DUE): written no earlier than overAt,
          // over 12 hours before the evening; its last evening if written before finalAt.
          if (
            queuedAt >= Date.parse(t.overAt) &&
            queuedAt < Date.parse(t.eveningAt) - 12 * hour
          ) {
            out.push({
              evening: t.eveningAt,
              final: queuedAt < Date.parse(t.finalAt),
            });
          }
          evening = resendEvening(new Date(evening + 30 * hour)).getTime();
        }
        return out;
      };
      // Spring (29 March 2026): the review's case, then every half hour over two days.
      expect(evenings(Date.parse('2026-03-26T05:05:00Z'))).toEqual([
        { evening: '2026-03-26T18:00:00.000Z', final: false },
        { evening: '2026-03-27T18:00:00.000Z', final: false },
        { evening: '2026-03-28T18:00:00.000Z', final: true },
      ]);
      // Autumn (25 October 2026): its first evening still in summer time.
      expect(evenings(Date.parse('2026-10-23T05:30:00Z'))).toEqual([
        { evening: '2026-10-24T17:00:00.000Z', final: false },
        { evening: '2026-10-25T18:00:00.000Z', final: false },
        { evening: '2026-10-26T18:00:00.000Z', final: true },
      ]);
      for (const start of ['2026-03-26T00:00:00Z', '2026-10-22T23:00:00Z']) {
        for (let h = 0; h < 72; h += 0.5) {
          const got = evenings(Date.parse(start) + h * hour);
          expect(got.length).toBe(3);
          expect(got.map((e) => e.final)).toEqual([false, false, true]);
        }
      }
    });

    it('sends the transcribe job of a new upload whose "finished" notice never came (REQ-TRN-027)', async () => {
      const { job: checkJob, story, video } = await openJob();
      await ended(checkJob, 'applied');
      await run(
        migrator,
        `UPDATE type::record('storyFile', $video)
           SET transcript = [{ startMs: 0, text: 'The first recording.' }]`,
        { video },
      );
      await run(
        apiUser,
        `RETURN fn::media::new_upload(type::record('storyFile', $video), time::now())`,
        { video },
      );

      // The second evening from now: over 12 hours after the job was written, at any time of day.
      now = new Date(now.getTime() + 48 * 60 * 60 * 1000);
      await sweep(RUNS['media-resend']);

      expect(queue.sent.filter((s) => s.orderingKey === story)).toEqual([
        {
          job: {
            jobId: expect.any(String),
            kind: 'transcribe',
            videoId: video,
          },
          orderingKey: story,
        },
      ]);
    });

    it('sends again only open jobs last sent over 12 hours ago, as api-user sends them, and records it', async () => {
      const due = await openJob();
      await sent(due.job, '13h');
      const recent = await openJob();
      await sent(recent.job, '11h');
      const done = await openJob();
      await sent(done.job, '13h');
      await ended(done.job, 'applied');
      const gaveUp = await openJob();
      await sent(gaveUp.job, '13h');
      await ended(gaveUp.job, 'gave_up');
      // Written moments ago, its send not recorded yet (api-user is still sending it).
      const fresh = await openJob();

      expect(await sweep(RUNS['media-resend'])).toBe(0);

      expect(queue.sent).toEqual([
        {
          job: { jobId: due.job, kind: 'check', videoId: due.video },
          orderingKey: due.story,
        },
      ]);
      expect(await job(due.job)).toMatchObject({
        sends: 2,
        reasons: ['bunny_finished', 'resent'],
        sentRecently: true,
      });
      for (const other of [recent, done, gaveUp]) {
        expect(await job(other.job)).toMatchObject({
          sends: 1,
          reasons: ['bunny_finished'],
        });
      }
      expect(await job(fresh.job)).toMatchObject({ sends: 0 });
      expect(lastLog('media-resend')).toMatchObject({
        selected: 1,
        deleted: 1,
        failed: 0,
        ids: [due.job],
      });

      // Sent now: the next evening's run doesn't send it again before its 12 hours are up.
      queue = new FakeQueue();
      await sweep(RUNS['media-resend']);
      expect(queue.sent).toEqual([]);
    });

    it('a dry run only logs; a failed send leaves the job for the next evening', async () => {
      const a = await openJob();
      await sent(a.job, '2d');

      await sweep(RUNS['media-resend'], { dryRun: true });
      expect(queue.sent).toEqual([]);
      expect(lastLog('media-resend')).toMatchObject({
        dryRun: true,
        ids: [a.job],
      });
      expect(await job(a.job)).toMatchObject({ sends: 1 });

      queue.failing = true;
      expect(await sweep(RUNS['media-resend'])).toBe(1);
      expect(lastLog('media-resend')).toMatchObject({
        failed: 1,
        failedIds: [a.job],
      });
      expect(await job(a.job)).toMatchObject({
        sends: 1,
        reasons: ['bunny_finished'],
      });

      queue.failing = false;
      await sweep(RUNS['media-resend']);
      expect(queue.sent.map((s) => s.job.jobId)).toEqual([a.job]);
      await ended(a.job, 'applied');
    });

    // The retries rule (Joel, 2026-11-27): the first send and three evenings, then no more.
    it('the third evening is the last: one retry_limit line as it is sent, then "a problem on our side"', async () => {
      const used = await openJob();
      // The first send (api-user's) and two evenings' resends, the last 13 hours ago.
      for (let i = 0; i < 3; i++) await sent(used.job, '13h');

      // Its last send fails: no line yet, as it is tried again (here: a rerun the same evening).
      queue.failing = true;
      let lines = await retryLimits(() => sweep(RUNS['media-resend']));
      expect(lines).toEqual([]);
      queue.failing = false;

      lines = await retryLimits(() => sweep(RUNS['media-resend']));
      expect(queue.sent.map((s) => s.job.jobId)).toContain(used.job);
      expect(await job(used.job)).toMatchObject({ sends: 4 });
      expect(lines).toEqual([
        { what: 'media_job_resend', id: used.job, tries: 4, then: 'gave_up' },
      ]);

      // Unanswered 13 hours on: not sent again, nothing more logged, and the moderators see it.
      await run(
        migrator,
        `UPDATE type::record('mediaJob', $job) SET sentAt = <datetime> $evening - 13h`,
        { job: used.job, evening: resendEvening(now).toISOString() },
      );
      queue = new FakeQueue();
      lines = await retryLimits(() => sweep(RUNS['media-resend']));
      expect(queue.sent.map((s) => s.job.jobId)).not.toContain(used.job);
      expect(lines).not.toContainEqual(
        expect.objectContaining({ id: used.job }),
      );
      expect(
        await rows(
          await t.service('api_admin'),
          `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
          { video: used.video },
        ),
      ).toEqual([{ retry: false, ours: false, unanswered: true }]);

      // The worker answers it after all (Pub/Sub kept the message): no longer our problem.
      await ended(used.job, 'applied');
      expect(
        await rows(
          await t.service('api_admin'),
          `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
          { video: used.video },
        ),
      ).toEqual([{ retry: false, ours: false, unanswered: false }]);
    });

    it('failed sends use up the evenings too: three evenings by the job’s age, the line on the third', async () => {
      // Never sent (api-user's send failed), and every evening's publish fails.
      const lost = await openJob();
      queue.failing = true;
      const hour = 60 * 60 * 1000;
      // The next London calendar evening after `evening` (itself an 18:00): 23 to 25 hours on.
      const nextEvening = (evening: Date) =>
        resendEvening(new Date(evening.getTime() + 30 * hour));
      // Its first evening: the first 18:00 strictly over 12 hours after it was written (as
      // stored), the evening after the latest one at or before that.
      const [{ queuedAt }] = await rows<{ queuedAt: string }>(
        migrator,
        `SELECT <string> queuedAt AS queuedAt FROM ONLY type::record('mediaJob', $job)`,
        { job: lost.job },
      );
      let evening = nextEvening(
        resendEvening(new Date(Date.parse(queuedAt) + 12 * hour)),
      );
      // Each run starts 7 minutes late, which must cost no evening.
      const evenings: { tried: boolean; lines: unknown[] }[] = [];
      for (let k = 0; k < 4; k++, evening = nextEvening(evening)) {
        const lines = await retryLimits(() =>
          sweep(RUNS['media-resend'], {
            now: new Date(evening.getTime() + 7 * 60 * 1000),
          }),
        );
        evenings.push({
          tried: (
            (lastLog('media-resend')?.['failedIds'] as string[]) ?? []
          ).includes(lost.job),
          lines: lines.filter((l) => (l as { id?: string }).id === lost.job),
        });
      }
      const line = {
        what: 'media_job_resend',
        id: lost.job,
        tries: 4,
        then: 'gave_up',
      };
      expect(evenings).toEqual([
        { tried: true, lines: [] },
        { tried: true, lines: [] },
        { tried: true, lines: [line] },
        { tried: false, lines: [] },
      ]);
      expect(await job(lost.job)).toMatchObject({ sends: 0 });
      queue.failing = false;
    });

    it('the nightly run never resends', async () => {
      const due = await openJob();
      await sent(due.job, '13h');
      const before = logs.length;
      await sweep(RUNS.nightly);
      expect(queue.sent).toEqual([]);
      expect(
        logs.slice(before).filter((l) => l['task'] === 'media-resend'),
      ).toEqual([]);
      expect(await job(due.job)).toMatchObject({ sends: 1 });
      await ended(due.job, 'applied');
    });
  });

  describe('the hand-run resend (media-resend-all)', () => {
    it('sends every open job once, the evening resend’s used-up ones too, never an ended one, leaving each job’s last-sent time and send count unchanged (REQ-ERR-044, REQ-ERR-045)', async () => {
      // Sent at the cap (its first send and three evenings), the last 40 days ago: Pub/Sub's
      // copies are gone and the evening resend is done with it.
      const stranded = await openJob();
      for (let i = 0; i < 4; i++) await sent(stranded.job, '40d');
      const recent = await openJob();
      await sent(recent.job, '1h');
      const applied = await openJob();
      await sent(applied.job, '40d');
      await ended(applied.job, 'applied');
      const gaveUp = await openJob();
      await sent(gaveUp.job, '40d');
      await ended(gaveUp.job, 'gave_up');

      await sweep(RUNS['media-resend']);
      expect(queue.sent.map((s) => s.job.jobId)).not.toContain(stranded.job);
      const strandedBefore = await job(stranded.job);
      const recentBefore = await job(recent.job);

      // Two a page, so the run reads several pages: it still sends every open job, once.
      queue = new FakeQueue();
      let code = -1;
      let events: Record<string, unknown>[] = [];
      const lines = await retryLimits(async () => {
        events = await resendAllEvents(async () => {
          code = await sweep(RUNS['media-resend-all'], { maxDeletions: 2 });
        });
      });
      expect(code).toBe(0);
      const ids = queue.sent.map((s) => s.job.jobId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(
        ids.filter((id) => [stranded.job, recent.job].includes(id)),
      ).toEqual([stranded.job, recent.job]);
      expect(ids).not.toContain(applied.job);
      expect(ids).not.toContain(gaveUp.job);
      // Each message carries the run's trace id (its ref without dashes), so the worker's job
      // continues the run's trace: Dapr drops message attributes.
      const traceId = String(events[0]?.['ref']).replace(/-/g, '');
      expect(traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(queue.sent.find((s) => s.job.jobId === stranded.job)).toEqual({
        job: {
          jobId: stranded.job,
          kind: 'check',
          videoId: stranded.video,
          traceId,
        },
        orderingKey: stranded.story,
      });
      expect(queue.sent.every((s) => s.job.traceId === traceId)).toBe(true);
      // Neither its last-sent time nor its count changes (CWA-32, CWA-40), only its reasons;
      // it is no retry, so it writes no retry_limit line.
      expect(await job(stranded.job)).toEqual({
        ...strandedBefore,
        reasons: ['bunny_finished', 'resent'],
      });
      expect(strandedBefore).toMatchObject({ sends: 4, sentRecently: false });
      expect(await job(recent.job)).toEqual({
        ...recentBefore,
        reasons: ['bunny_finished', 'resent'],
      });
      expect(await job(applied.job)).toMatchObject({ sends: 1 });
      expect(lines).toEqual([]);
      const open = await rows<string>(
        migrator,
        `SELECT VALUE record::id(id) FROM mediaJob WHERE doneAt = NONE`,
      );
      expect([...ids].sort()).toEqual([...open].sort());
      // One wide event for the run, with its ref, its time, every database read and write
      // and every publish timed, and the counts; runTasks writes no line of its own for it.
      expect(lastLog('media-resend-all')).toBeUndefined();
      expect(events).toHaveLength(1);
      const [event] = events;
      expect(event).toMatchObject({
        severity: 'INFO',
        message: expect.stringMatching(
          new RegExp(
            `^media-resend-all: sent ${open.length} of ${open.length} open, 0 failed in \\d+ ms$`,
          ),
        ),
        event: 'job',
        ref: expect.stringMatching(/^[0-9a-f-]{36}$/),
        service: { name: 'housekeeping' },
        outcome: 'ok',
        task: 'media-resend-all',
        dryRun: false,
        selected: open.length,
        deleted: open.length,
        failed: 0,
        more: false,
        ids,
        job: { name: 'media-resend-all', duration_ms: expect.any(Number) },
        // A page of two: one read per page, an empty last page included, and one write per send.
        db: { calls: Math.ceil((open.length + 1) / 2) + open.length },
        external: { pubsub: { calls: open.length, ms: expect.any(Number) } },
      });
      expect(event).not.toHaveProperty('error');
      expect(unlistedLogFields(events)).toEqual([]);

      // The evening resend still leaves the stranded job alone.
      queue = new FakeQueue();
      await sweep(RUNS['media-resend']);
      expect(queue.sent.map((s) => s.job.jobId)).not.toContain(stranded.job);
      await ended(stranded.job, 'applied');
      await ended(recent.job, 'applied');
    });

    it('a dry run lists every open job and sends nothing; a failed send is listed, fails the event and the run answers 1, with no retry_limit line (REQ-ERR-044)', async () => {
      const a = await openJob();
      await sent(a.job, '40d');

      const [dry] = await resendAllEvents(() =>
        sweep(RUNS['media-resend-all'], { dryRun: true }),
      );
      expect(queue.sent).toEqual([]);
      expect(dry).toMatchObject({
        outcome: 'ok',
        dryRun: true,
        message: expect.stringMatching(
          /^media-resend-all: dry run, \d+ open, none sent in \d+ ms$/,
        ),
      });
      expect(dry?.['ids']).toContain(a.job);
      expect(dry).not.toHaveProperty('external');
      expect(await job(a.job)).toMatchObject({ sends: 1 });

      queue.failing = true;
      let code = -1;
      let events: Record<string, unknown>[] = [];
      const lines = await retryLimits(async () => {
        events = await resendAllEvents(async () => {
          code = await sweep(RUNS['media-resend-all']);
        });
      });
      expect(code).toBe(1);
      // Nothing runs it again by itself, so no retry_limit line says something will.
      expect(lines).toEqual([]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        severity: 'ERROR',
        outcome: 'error',
        error: {
          type: 'media_job_send',
          code: 'some_sends_failed',
          retriable: true,
        },
        external: { pubsub: { status: 'error' } },
      });
      expect(events[0]?.['failedIds']).toContain(a.job);
      expect(await job(a.job)).toMatchObject({
        sends: 1,
        reasons: ['bunny_finished'],
      });
      queue.failing = false;
      await ended(a.job, 'applied');
    });

    it('a hand-run send leaves the evening resend its remaining evenings: the same evening sends it again, and the third evening is still the last, with one retry_limit line (REQ-ERR-045)', async () => {
      // The first send (api-user's) and one evening's resend, the last 13 hours ago.
      const young = await openJob();
      for (let i = 0; i < 2; i++) await sent(young.job, '13h');
      const before = await job(young.job);

      await sweep(RUNS['media-resend-all']);
      expect(queue.sent.map((s) => s.job.jobId)).toContain(young.job);
      expect(await job(young.job)).toMatchObject({
        sends: 2,
        sentAt: before.sentAt,
      });

      // Evening by evening as if the hand-run send never happened. Its last send still reads
      // 13 hours old, so this evening sends it once more (the accepted duplicate, CWA-40); had
      // the hand-run send counted, this send would be the fourth and write the line.
      const lastSent13hAgo = () =>
        run(
          migrator,
          `UPDATE type::record('mediaJob', $job) SET sentAt = <datetime> $evening - 13h`,
          { job: young.job, evening: resendEvening(now).toISOString() },
        );
      queue = new FakeQueue();
      let lines = await retryLimits(() => sweep(RUNS['media-resend']));
      expect(queue.sent.map((s) => s.job.jobId)).toContain(young.job);
      expect(await job(young.job)).toMatchObject({ sends: 3 });
      expect(lines).toEqual([]);

      await lastSent13hAgo();
      queue = new FakeQueue();
      lines = await retryLimits(() => sweep(RUNS['media-resend']));
      expect(await job(young.job)).toMatchObject({ sends: 4 });
      expect(lines).toEqual([
        { what: 'media_job_resend', id: young.job, tries: 4, then: 'gave_up' },
      ]);
      await ended(young.job, 'applied');
    });

    it('a job showing "a problem on our side" still shows it right after a hand-run send (REQ-ERR-045)', async () => {
      // Its first send and three evenings' resends, the last 13 hours ago: unanswered.
      const stuck = await openJob();
      for (let i = 0; i < 4; i++) await sent(stuck.job, '13h');
      const admin = await t.service('api_admin');
      const mark = () =>
        rows(
          admin,
          `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
          { video: stuck.video },
        );
      expect(await mark()).toEqual([
        { retry: false, ours: false, unanswered: true },
      ]);
      const before = await job(stuck.job);

      await sweep(RUNS['media-resend-all']);
      expect(queue.sent.map((s) => s.job.jobId)).toContain(stuck.job);
      expect(await job(stuck.job)).toMatchObject({
        sends: before.sends,
        sentAt: before.sentAt,
      });
      expect(await mark()).toEqual([
        { retry: false, ours: false, unanswered: true },
      ]);
      await ended(stuck.job, 'applied');
    });

    it('a run stopped by an error writes its event as failed, with an error line beside it, and answers 1 (REQ-ERR-044)', async () => {
      let code = -1;
      const before = written.length;
      const events = await resendAllEvents(async () => {
        code = await sweep(RUNS['media-resend-all'], { mediaJobs: null });
      });
      expect(code).toBe(1);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        severity: 'ERROR',
        outcome: 'error',
        error: { type: 'Error', code: 'stopped', retriable: true },
        message: expect.stringContaining('stopped by an error'),
      });
      const errorLine = written
        .slice(before)
        .find((e) => e['event'] === 'error');
      expect(errorLine).toMatchObject({
        ref: events[0]?.['ref'],
        stack_trace: expect.stringContaining('media job topics are not set'),
      });
      expect(lastLog('media-resend-all')).toBeUndefined();
    });

    it('the nightly run and the evening resend never run it', async () => {
      const before = logs.length;
      const events = await resendAllEvents(async () => {
        await sweep(RUNS.nightly);
        await sweep(RUNS['media-resend']);
      });
      expect(events).toEqual([]);
      expect(
        logs.slice(before).filter((l) => l['task'] === 'media-resend-all'),
      ).toEqual([]);
    });
  });

  it('the nightly run deletes ended jobs 30 days after they ended, and nothing else', async () => {
    const old = await openJob();
    await ended(old.job, 'applied', '31d');
    const oldGaveUp = await openJob();
    await ended(oldGaveUp.job, 'gave_up', '31d');
    const recent = await openJob();
    await ended(recent.job, 'stale', '29d');
    const open = await openJob();
    await sent(open.job, '40d');

    expect(await sweep(RUNS.nightly)).toBe(0);

    expect(await job(old.job)).toBeUndefined();
    expect(await job(oldGaveUp.job)).toBeUndefined();
    expect(await job(recent.job)).toBeDefined();
    expect(await job(open.job)).toBeDefined();
    expect(lastLog('old-media-jobs')).toMatchObject({ deleted: 2 });
    expect(
      [...(lastLog('old-media-jobs')?.['ids'] as string[])].sort(),
    ).toEqual([old.job, oldGaveUp.job].sort());
  });

  // Joel, 2026-11-14: a story's checks stay while it waits for review, so its give-ups keep
  // counting towards the nightly retries; they go 30 days after they ended once it is decided.
  it('the 30-day tidy-up skips the jobs of a story still waiting for review', async () => {
    const waiting = await openJob();
    await run(
      pat,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
      { story: waiting.story },
    );
    await ended(waiting.job, 'gave_up', '31d');

    expect(await sweep(RUNS.nightly)).toBe(0);
    expect(await job(waiting.job)).toBeDefined();
    // The database refuses it too, whatever housekeeping asks.
    await run(housekeeping, `DELETE type::record('mediaJob', $job)`, {
      job: waiting.job,
    }).catch(() => undefined);
    expect(await job(waiting.job)).toBeDefined();

    // Its owner takes it back to edit: no longer waiting, so it goes.
    await run(
      pat,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'editStarted' }`,
      { story: waiting.story },
    );
    expect(await sweep(RUNS.nightly)).toBe(0);
    expect(await job(waiting.job)).toBeUndefined();
  });

  // Joel, 2026-11-14: a story the site took off itself keeps its checks too, so its 3
  // nightly retries never start again; one a moderator took down doesn't.
  it('the 30-day tidy-up keeps the jobs of a story the site took off', async () => {
    const admin = await t.service('api_admin');
    const published = async () => {
      const j = await openJob();
      await run(
        migrator,
        `UPDATE type::record('storyFile', $video) SET processing = 'ready', thumbnailPath = $video + '/thumbnail.jpg', width = 1920,
           height = 1080, lengthSeconds = 60`,
        { video: j.video },
      );
      await run(
        pat,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
        { story: j.story },
      );
      await loadApproval(migrator, j.story);
      return j;
    };
    const bySite = await published();
    await ended(bySite.job, 'gave_up', '31d');
    // Its file breaks: the site takes it off.
    await run(
      migrator,
      `UPDATE type::record('storyFile', $video) SET processing = 'processing'`,
      { video: bySite.video },
    );
    const byModerator = await published();
    await ended(byModerator.job, 'gave_up', '31d');
    await run(
      admin,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story),
         action: 'hiddenByModerator', comment: 'Taken down for now', by: user:moderator, staffEmail: 'moderator@heisreal.today' }`,
      { story: byModerator.story },
    );

    expect(await sweep(RUNS.nightly)).toBe(0);
    expect(await job(bySite.job)).toBeDefined();
    expect(await job(byModerator.job)).toBeUndefined();
    // The database refuses it too, whatever housekeeping asks.
    await run(housekeeping, `DELETE type::record('mediaJob', $a)`, {
      a: bySite.job,
    }).catch(() => undefined);
    expect(await job(bySite.job)).toBeDefined();
  });

  it('housekeeping may open only a check with its own reason (resent)', async () => {
    const { job, video } = await openJob();
    await ended(job, 'gave_up');
    for (const [kind, reason] of [
      ['check', 'bunny_finished'],
      ['render', 'resent'],
    ]) {
      await expect(
        rows(
          housekeeping,
          `RETURN fn::media::queue_job(type::record('storyFile', $video), $kind, $reason)`,
          { video, kind, reason },
        ),
      ).rejects.toThrow();
    }
  });

  // Part 1a (Joel, 2026-11-10): a waiting story whose newest media job gave up on our side gets a
  // new check each night, for up to 3 nights; then the moderation queue says it's our problem.
  it('the nightly run opens a new check of a waiting story whose job gave up on our side, for 3 nights (REQ-MOD-107)', async () => {
    const openCheck = async (video: string) =>
      (
        await rows<{ id: string; reasons: string[] }>(
          migrator,
          `SELECT <string> record::id(id) AS id, reasons FROM mediaJob
             WHERE file = type::record('storyFile', $video) AND kind = 'check'
               AND doneAt = NONE`,
          { video },
        )
      )[0];
    const waiting = async () => {
      const j = await openJob();
      await run(
        pat,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
        { story: j.story },
      );
      // Sending opened a check (reason submitted), which joined the open one.
      return j;
    };
    const retried = async () => {
      expect(await sweep(RUNS.nightly)).toBe(0);
      return (lastLog('media-retry')?.['ids'] as string[]) ?? [];
    };

    const ours = await waiting();
    await ended(ours.job, 'gave_up');
    // Not retried: a draft, a story whose job is still open, and one Bunny failed for good.
    const draftJob = await openJob();
    await ended(draftJob.job, 'gave_up');
    const stillOpen = await waiting();
    const unusable = await waiting();
    await ended(unusable.job, 'gave_up', '0s', 'file_unusable');
    await run(
      migrator,
      `UPDATE type::record('storyFile', $video) SET processing = 'failed'`,
      { video: unusable.video },
    );

    expect(await retried()).toEqual([ours.video]);
    expect(await openCheck(ours.video)).toMatchObject({ reasons: ['resent'] });
    expect(queue.sent).toEqual([]);
    expect(await openCheck(stillOpen.video)).toMatchObject({
      id: stillOpen.job,
    });
    expect(await openCheck(draftJob.video)).toBeUndefined();
    expect(await openCheck(unusable.video)).toBeUndefined();

    // That check gives up too, and the next, and the next: three nights, then no more. The night
    // that opens the third and last says so, once, with the shared line.
    const nights: unknown[][] = [];
    for (let night = 2; night <= 3; night++) {
      await ended((await openCheck(ours.video))!.id, 'gave_up');
      nights.push(
        await retryLimits(async () =>
          expect(await retried()).toEqual([ours.video]),
        ),
      );
    }
    expect(nights).toEqual([
      [],
      [
        {
          what: 'media_nightly_retry',
          id: ours.video,
          tries: 4,
          then: 'gave_up',
        },
      ],
    ]);
    await ended((await openCheck(ours.video))!.id, 'gave_up', '0s', 'other');
    let left: string[] = [];
    const lines = await retryLimits(async () => (left = await retried()));
    expect(left).toEqual([]);
    expect(lines).toEqual([]);
    expect(await openCheck(ours.video)).toBeUndefined();
    expect(
      await rows(
        await t.service('api_admin'),
        `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
        { video: ours.video },
      ),
    ).toEqual([{ retry: false, ours: true, unanswered: false }]);
  });

  it('the nightly run also checks a waiting story’s file again when the video host’s last notice never came: not counted as a retry, and only when nothing else is under way (REQ-MOD-168)', async () => {
    const waiting = async (processing: string | undefined = 'processing') => {
      const j = await openJob();
      await run(
        pat,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
        { story: j.story },
      );
      await run(
        migrator,
        `UPDATE type::record('storyFile', $video) SET processing = $processing`,
        { video: j.video, processing },
      );
      return j;
    };
    const openChecks = (video: string) =>
      rows<{ id: string; reasons: string[] }>(
        migrator,
        `SELECT <string> record::id(id) AS id, reasons FROM mediaJob
           WHERE file = type::record('storyFile', $video) AND kind = 'check'
             AND doneAt = NONE`,
        { video },
      );
    const retried = async () => {
      expect(await sweep(RUNS.nightly)).toBe(0);
      return (lastLog('media-retry')?.['ids'] as string[]) ?? [];
    };

    // The first check found it still encoding (`applied`), and no other notice came.
    const stranded = await waiting();
    await ended(stranded.job, 'applied', '5h');
    // Left alone: asked about only just now, with a job open, ready, or a draft.
    const justAsked = await waiting();
    await ended(justAsked.job, 'applied', '1h');
    const open = await waiting();
    const done = await waiting('ready');
    await ended(done.job, 'applied', '5h');
    const unsent = await openJob();
    await run(
      migrator,
      `UPDATE type::record('storyFile', $video) SET processing = 'processing'`,
      { video: unsent.video },
    );
    await ended(unsent.job, 'applied', '5h');

    // Still encoding every night: no give-up is counted, so it is never the last try.
    for (let night = 1; night <= 5; night++) {
      let ids: string[] = [];
      expect(await retryLimits(async () => (ids = await retried()))).toEqual(
        [],
      );
      expect(ids).toEqual([stranded.video]);
      const [check] = await openChecks(stranded.video);
      expect(check.reasons).toEqual(['resent']);
      // Open now, so another run the same night adds nothing.
      expect(await retried()).toEqual([]);
      await ended(check.id, 'applied', '5h');
    }
    expect(queue.sent).toEqual([]);
    expect((await openChecks(open.video)).map((j) => j.id)).toEqual([open.job]);
    for (const { video } of [justAsked, done, unsent]) {
      expect(await openChecks(video)).toEqual([]);
    }

    // Our own give-up afterwards still has all its nights.
    expect(await retried()).toEqual([stranded.video]);
    let nights = 0;
    for (;;) {
      const [check] = await openChecks(stranded.video);
      if (!check) break;
      await ended(check.id, 'gave_up');
      if ((await retried()).length) nights++;
    }
    expect(nights).toBe(3);
  });

  describe('the nightly re-check, one file at a time', () => {
    /** A waiting story whose file is still being processed, its check ended `ago`. */
    const stranded = async (outcome: string, ago: string) => {
      const j = await openJob();
      await run(
        pat,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
        { story: j.story },
      );
      await run(
        migrator,
        `UPDATE type::record('storyFile', $video) SET processing = 'processing'`,
        { video: j.video },
      );
      await ended(j.job, outcome, ago);
      return j;
    };
    const openCheck = async (video: string) =>
      (
        await rows<string>(
          migrator,
          `SELECT VALUE <string> record::id(id) FROM mediaJob
             WHERE file = type::record('storyFile', $video) AND doneAt = NONE`,
          { video },
        )
      )[0];
    /** Housekeeping's login, with `step` run once between finding the files and opening a check. */
    const stepBeforeOpening = (step: () => Promise<unknown>) => {
      let done = false;
      return {
        query: (sql: string, vars?: Record<string, unknown>) => ({
          json: () => ({
            responses: async () => {
              if (!done && sql.includes('fn::media::queue_job')) {
                done = true;
                await step();
              }
              return housekeeping.query(sql, vars).json().responses();
            },
          }),
        }),
      } as unknown as Surreal;
    };
    const lastIds = () => lastLog('media-retry')?.['ids'];
    afterEach(async () => {
      // Nothing left due for the next test.
      await run(
        migrator,
        `UPDATE storyFile SET processing = 'ready', thumbnailPath = 'x/thumbnail.jpg',
           width = 1920, height = 1080, lengthSeconds = 60 WHERE processing = 'processing'`,
      );
    });

    it.each(['applied', 'gave_up'])(
      'opens no check once the owner has started editing, or another check has just answered (last one: %s) (REQ-MOD-107, REQ-MOD-168)',
      async (outcome) => {
        const edited = await stranded(outcome, '5h');
        const db = stepBeforeOpening(() =>
          run(
            pat,
            `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'editStarted' }`,
            { story: edited.story },
          ),
        );
        expect(await sweep(RUNS.nightly, { db })).toBe(0);
        expect(await openCheck(edited.video)).toBeUndefined();
        expect(lastIds()).toEqual([]);

        const answered = await stranded(outcome, '5h');
        const meanwhile = stepBeforeOpening(async () => {
          const [{ job: id }] = await rows<{ job: string }>(
            apiUser,
            `RETURN fn::media::queue_job(type::record('storyFile', $video), 'check', 'bunny_finished')`,
            { video: answered.video },
          );
          await ended(id, 'applied');
        });
        expect(await sweep(RUNS.nightly, { db: meanwhile })).toBe(0);
        expect(await openCheck(answered.video)).toBeUndefined();
        expect(lastIds()).toEqual([]);
      },
    );

    it('takes the file asked about longest ago first, so none waits behind older ones for ever (REQ-MOD-168)', async () => {
      const older = await stranded('applied', '6h');
      const newer = await stranded('applied', '5h');
      const turns: unknown[] = [];
      for (let night = 0; night < 4; night++) {
        expect(await sweep(RUNS.nightly, { maxDeletions: 1 })).toBe(0);
        const [video] = lastIds() as string[];
        turns.push(video);
        // Still encoding: older than the other file's next turn, but asked about later.
        await ended(await openCheck(video), 'applied', `${290 - night * 10}m`);
      }
      expect(turns).toEqual([
        older.video,
        newer.video,
        older.video,
        newer.video,
      ]);
    });
  });

  // Joel, 2026-11-14: the same nightly retry for a published story the site took off itself
  // while its file isn't ready; never for one a moderator hid. After 3 nights it stays off.
  it('the nightly run also re-checks a story the site took off itself, for 3 nights, never one a moderator hid (REQ-MOD-109)', async () => {
    const admin = await t.service('api_admin');
    const openCheck = async (video: string) =>
      (
        await rows<{ id: string }>(
          migrator,
          `SELECT <string> record::id(id) AS id FROM mediaJob
             WHERE file = type::record('storyFile', $video) AND kind = 'check'
               AND doneAt = NONE`,
          { video },
        )
      )[0];
    const statusOf = async (story: string) =>
      (
        await rows<string>(
          migrator,
          `SELECT VALUE currentStatus.status FROM ONLY type::record('story', $story)`,
          { story },
        )
      )[0];
    /** A published story of pat's whose open check then gives up on our side. */
    const published = async () => {
      const j = await openJob();
      await run(
        migrator,
        `UPDATE type::record('storyFile', $video) SET processing = 'ready', thumbnailPath = $video + '/thumbnail.jpg', width = 1920,
           height = 1080, lengthSeconds = 60`,
        { video: j.video },
      );
      await run(
        pat,
        `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
        { story: j.story },
      );
      await loadApproval(migrator, j.story);
      expect(await statusOf(j.story)).toBe('approved');
      return j;
    };
    const retried = async () => {
      expect(await sweep(RUNS.nightly)).toBe(0);
      return (lastLog('media-retry')?.['ids'] as string[]) ?? [];
    };

    // Taken off by the site: its file is processing again, and the check gave up on our side.
    const bySite = await published();
    await run(
      migrator,
      `UPDATE type::record('storyFile', $video) SET processing = 'processing'`,
      { video: bySite.video },
    );
    expect(await statusOf(bySite.story)).toBe('hidden');
    await ended(bySite.job, 'gave_up', '0s', 'bunny_unavailable');
    // Hidden by a moderator: never re-checked by the nightly run.
    const byModerator = await published();
    await run(
      admin,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story),
         action: 'hiddenByModerator', comment: 'Taken down for now', by: user:moderator, staffEmail: 'moderator@heisreal.today' }`,
      { story: byModerator.story },
    );
    expect(await statusOf(byModerator.story)).toBe('hidden');
    await ended(byModerator.job, 'gave_up');

    expect(await retried()).toEqual([bySite.video]);
    expect(await openCheck(byModerator.video)).toBeUndefined();
    for (let night = 2; night <= 3; night++) {
      await ended((await openCheck(bySite.video))!.id, 'gave_up');
      expect(await retried()).toEqual([bySite.video]);
    }
    await ended((await openCheck(bySite.video))!.id, 'gave_up');
    expect(await retried()).toEqual([]);
    // It stays off the site, marked as our problem.
    expect(await statusOf(bySite.story)).toBe('hidden');
    expect(
      await rows(
        admin,
        `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
        { video: bySite.video },
      ),
    ).toEqual([{ retry: false, ours: true, unanswered: false }]);
  });

  // Joel, 2026-11-14: "Retries must be capped": after the 3 nightly retries no chore opens
  // a check, and the "our side" marker stays.
  it('the whole nightly run opens no check after the 3 retries', async () => {
    const admin = await t.service('api_admin');
    const openCheck = async (video: string) =>
      (
        await rows<{ id: string }>(
          migrator,
          `SELECT <string> record::id(id) AS id FROM mediaJob
             WHERE file = type::record('storyFile', $video) AND kind = 'check'
               AND doneAt = NONE`,
          { video },
        )
      )[0];
    const ourProblem = async (video: string) =>
      rows(
        admin,
        `RETURN fn::media::our_problem(type::record('storyFile', $video))`,
        { video },
      );
    const j = await openJob();
    await run(
      pat,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
      { story: j.story },
    );
    await ended(j.job, 'gave_up');

    let checks = 0;
    for (let night = 1; night <= 6; night++) {
      expect(await sweep(RUNS.nightly)).toBe(0);
      const opened = await openCheck(j.video);
      if (opened) {
        checks++;
        await ended(opened.id, 'gave_up');
      }
    }
    expect(checks).toBe(3);
    expect(await openCheck(j.video)).toBeUndefined();
    expect(await ourProblem(j.video)).toEqual([
      { retry: false, ours: true, unanswered: false },
    ]);
  });

  it('housekeeping reads only an entry’s story, status, time and system hide reason from the status log (never publishedAt)', async () => {
    const { story, video } = await openJob();
    // As the result writer marks it ready (only a system user may), so it can be approved.
    await run(
      migrator,
      `UPDATE type::record('storyFile', $video) SET processing = 'ready', thumbnailPath = $video + '/thumbnail.jpg', width = 1920,
         height = 1080, lengthSeconds = 60`,
      { video },
    );
    await run(
      pat,
      `CREATE storyStatusLog CONTENT { story: type::record('story', $story), action: 'sent' }`,
      { story },
    );
    await loadApproval(migrator, story);
    // The approval entry carries publishedAt (a privileged read shows it)…
    const full = await rows<Record<string, unknown>>(
      migrator,
      `SELECT * FROM storyStatusLog WHERE story = type::record('story', $story)
         AND action = 'approved'`,
      { story },
    );
    expect(full).toHaveLength(1);
    expect(full[0]['publishedAt']).toBeDefined();
    // …but housekeeping's SELECT * sees only story, status and time (never who, what was said,
    // the action, the files or publishedAt), and not the pending ("sent") entry at all (block
    // list: only one still holding an address 30 days old).
    const seen = await rows<Record<string, unknown>>(
      housekeeping,
      `SELECT * FROM storyStatusLog WHERE story = type::record('story', $story)`,
      { story },
    );
    expect(seen.map((e) => e['status'])).toEqual(['approved']);
    for (const entry of seen) {
      expect(Object.keys(entry).sort()).toEqual([
        'at',
        'id',
        'status',
        'story',
      ]);
    }
  });

  it('a run is the nightly one unless it says media-resend, which needs both topics (REQ-TRN-017)', () => {
    const env = {
      GCP_PROJECT: 'p',
      SURREAL_URL: 'ws://db:8000',
      SURREAL_NAMESPACE: 'n',
      SURREAL_DATABASE: 'd',
      SURREAL_USER: 'housekeeping',
      SURREAL_PASSWORD_SECRET: 's',
      BUNNY_STREAM_LIBRARY_ID: '1',
      BUNNY_STREAM_API_KEY_SECRET: 'k',
    };
    const topics = {
      MEDIA_JOBS_TOPIC: 'media-jobs',
      TRANSCRIBE_JOBS_TOPIC: 'transcribe-jobs',
    };
    const both = { media: 'media-jobs', transcribe: 'transcribe-jobs' };
    expect(housekeepingConfig(env)).toMatchObject({
      run: 'nightly',
      mediaJobTopics: null,
    });
    for (const run of ['media-resend', 'media-resend-all']) {
      expect(
        housekeepingConfig({ ...env, HOUSEKEEPING_CHORES: run, ...topics }),
      ).toMatchObject({ run, mediaJobTopics: both });
      expect(() =>
        housekeepingConfig({ ...env, HOUSEKEEPING_CHORES: run }),
      ).toThrow(RefusedError);
      // Without the transcribe topic a resend couldn't send transcribe jobs where they belong.
      expect(() =>
        housekeepingConfig({
          ...env,
          HOUSEKEEPING_CHORES: run,
          MEDIA_JOBS_TOPIC: 'media-jobs',
        }),
      ).toThrow('needs MEDIA_JOBS_TOPIC and TRANSCRIBE_JOBS_TOPIC');
    }
    expect(() =>
      housekeepingConfig({
        ...env,
        ...topics,
        TRANSCRIBE_JOBS_TOPIC: 'projects/p/topics/t',
      }),
    ).toThrow('TRANSCRIBE_JOBS_TOPIC must be a topic name');
    expect(() =>
      housekeepingConfig({ ...env, HOUSEKEEPING_CHORES: 'everything' }),
    ).toThrow(RefusedError);
  });
});

describe('the media-jobs publisher', () => {
  // A host with no port made the client dial "host:undefined": every publish hung (2026-12-01).
  it('reaches the London endpoint on port 443 (REQ-ERR-035)', async () => {
    const config = await new PubSub({
      projectId: 'heisreal-test',
      apiEndpoint: LONDON_PUBSUB,
    }).getClientConfig();
    expect(config.servicePath).toBe('europe-west2-pubsub.googleapis.com');
    expect(config.port).toBe(443);
  });

  it('a publish abandoned at the cap that fails later never lets the story’s next two overtake each other (REQ-ERR-035)', async () => {
    // The real client's ordered queue; only the network call is replaced.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const topic = new PubSub({ projectId: 'heisreal-test' }).topic('t', {
        batching: { maxMessages: 1 },
        messageOrdering: true,
      });
      const calls: { job: string; answer: (err: Error | null) => void }[] = [];
      Object.assign(topic, {
        request: (
          config: { reqOpts: { messages: { data: Buffer }[] } },
          callback: (err: Error | null, resp?: object) => void,
        ) =>
          calls.push({
            job: JSON.parse(config.reqOpts.messages[0].data.toString()).jobId,
            answer: (err) =>
              callback(err, err ? undefined : { messageIds: ['m'] }),
          }),
      });
      const job = (jobId: string) => ({
        jobId,
        kind: 'check' as const,
        videoId: 'v1',
      });
      const settle = () => new Promise((resolve) => setImmediate(resolve));

      const a = publishInOrder(topic, job('A'), 'story1', 10_000);
      const aTimedOut = expect(a).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await aTimedOut;
      const b = publishInOrder(topic, job('B'), 'story1', 10_000);
      await settle();
      calls[0].answer(new Error('DEADLINE_EXCEEDED')); // A fails late
      await settle();
      const c = publishInOrder(topic, job('C'), 'story1', 10_000);
      await settle();

      // C waits for B: one call at a time per story.
      expect(calls.map((call) => call.job)).toEqual(['A', 'B']);
      calls[1].answer(null);
      await b;
      // The client starts the key's next batch on its 10 ms batching timer.
      await vi.advanceTimersByTimeAsync(10);
      expect(calls.map((call) => call.job)).toEqual(['A', 'B', 'C']);
      calls[2].answer(null);
      await c;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the topic each resent job goes to', () => {
  /** A topic that only records what was published on it. */
  const recording = () => {
    const sent: unknown[] = [];
    const topic = {
      publishMessage: async (m: { json: unknown }) => {
        sent.push(m.json);
        return 'm';
      },
      resumePublishing: () => undefined,
    } as unknown as OrderedTopic;
    return { sent, topic };
  };

  it('resends transcribe jobs on their own topic and every other kind on media-jobs (REQ-TRN-017)', async () => {
    const media = recording();
    const transcribe = recording();
    const jobs = routedMediaJobs(media.topic, transcribe.topic);
    const job = (kind: string) => ({
      jobId: `job-${kind}`,
      kind,
      videoId: 'v1',
    });
    for (const kind of ['check', 'transcribe', 'render']) {
      await jobs.publish(job(kind), 'story1');
    }
    expect(media.sent).toEqual([job('check'), job('render')]);
    expect(transcribe.sent).toEqual([job('transcribe')]);
  });
});
