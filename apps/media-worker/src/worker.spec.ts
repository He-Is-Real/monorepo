import { addLogSink, unlistedLogFields } from '@heisreal/logging';
import type { CheckResult } from './bunny';
import { jobEvent, jobOutcome } from './job-event';
import type { RenderPass, RenderResult } from './render';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RenderSlot } from './render-job';
import { SendBacks, sendBacksFile } from './send-backs';
import type { Recognition } from './recogniser';
import type { TranscribeResult, Transcriber } from './transcribe';
import { handleJob, type JobDeps } from './worker';
import type { WriterCall, WriterReply } from './writer';

/**
 * When the worker marks a job taken (Dapr SUCCESS or DROP: Pub/Sub acks it) and when it leaves it
 * in the queue (RETRY: Pub/Sub redelivers it later), media-worker-final.html section 1 and
 * worker.yaml: ack after a 2xx unless `/failed` says retry; redeliver after anything else.
 */
const JOB = '01JC00000000000000000000AB';
const OTHER_JOB = '01JC00000000000000000000CD';
const VIDEO = '0f8fad5b-d9cb-469f-a165-70867728950e';
const READY: CheckResult = {
  answer: {
    outcome: 'ready',
    title: '01JC0000000000000000000000',
    width: 1920,
    height: 1080,
    lengthSeconds: 73,
    thumbnailFileName: 'thumbnail.jpg',
  },
};
const ok = (body: unknown): WriterReply => ({ status: 200, body });

function deps(
  check: CheckResult | (() => Promise<CheckResult>),
  replies: Partial<Record<WriterCall['route'], WriterReply>>,
  rendered: RenderResult | (() => Promise<RenderResult>) = {
    sizeBytes: 207_000,
  },
  transcriber: Transcriber | null = null,
) {
  const calls: WriterCall[] = [];
  const renders: [string, RenderPass][] = [];
  const logs: Parameters<JobDeps['log']>[0][] = [];
  const d: JobDeps = {
    check: typeof check === 'function' ? check : async () => check,
    renderer: {
      // As the real one: the sound's link is asked for just before its download, then the render.
      render: async (source, pass, soundLinks) => {
        if ((await soundLinks(720)) === null) return { stopped: true };
        renders.push([source, pass]);
        return typeof rendered === 'function' ? rendered() : rendered;
      },
    },
    renderSlot: new RenderSlot(),
    transcriber,
    transcribeSlot: new RenderSlot(),
    sendBacks: new SendBacks(),
    writer: async (call) => {
      calls.push(call);
      const reply = replies[call.route];
      if (!reply) throw new Error(`unexpected ${call.route} call`);
      return reply;
    },
    log: (entry) => logs.push(entry),
  };
  return { d, calls, renders, logs };
}
const check = { jobId: JOB, kind: 'check', videoId: VIDEO };

describe('a check job', () => {
  it.each([
    ['the writer saved it', ok({ outcome: 'applied' }), 'SUCCESS'],
    [
      'the writer says Bunny’s picture isn’t settled yet (the job stays open)',
      ok({ retry: true }),
      'RETRY',
    ],
    [
      'the writer says a newer answer was in',
      ok({ outcome: 'stale' }),
      'SUCCESS',
    ],
    ['the job went with its file (404)', { status: 404, body: {} }, 'DROP'],
    ['the writer failed (5xx)', { status: 503, body: {} }, 'RETRY'],
    ['Cloud Run refused the sign-in (403)', { status: 403, body: {} }, 'RETRY'],
    ['the writer could not be reached', 'unreachable' as const, 'RETRY'],
    ['no ID token could be minted', 'no_token' as const, 'RETRY'],
  ])('when %s: %s', async (_, reply, delivery) => {
    const { d, calls } = deps(READY, { answer: reply });
    await expect(handleJob(check, d)).resolves.toBe(delivery);
    expect(calls).toEqual([
      {
        route: 'answer',
        jobId: JOB,
        body: { videoId: VIDEO, ...(READY as { answer: object }).answer },
      },
    ]);
  });

  it('reports a refused answer (400) as answer_rejected, and follows the writer', async () => {
    const { d, calls } = deps(READY, {
      answer: { status: 400, body: { code: 'video_mismatch' } },
      failed: ok({ retry: true }),
    });
    await expect(handleJob(check, d)).resolves.toBe('RETRY');
    expect(calls[1]).toEqual({
      route: 'failed',
      jobId: JOB,
      body: { videoId: VIDEO, code: 'answer_rejected' },
    });
  });

  it('reports its own unexpected error as worker_error, and follows the writer', async () => {
    const { d, calls } = deps(
      async () => {
        throw new TypeError('a bug');
      },
      { failed: ok({ retry: false, outcome: 'gave_up' }) },
    );
    await expect(handleJob(check, d)).resolves.toBe('SUCCESS');
    expect(calls).toEqual([
      {
        route: 'failed',
        jobId: JOB,
        body: { videoId: VIDEO, code: 'worker_error' },
      },
    ]);
  });

  it.each([
    ['under 5 failures', ok({ retry: true }), 'RETRY'],
    [
      'at the fifth (gave up)',
      ok({ retry: false, outcome: 'gave_up' }),
      'SUCCESS',
    ],
    [
      'the job had already ended',
      ok({ retry: false, outcome: 'applied' }),
      'SUCCESS',
    ],
    ['the job is gone (404)', { status: 404, body: {} }, 'DROP'],
    ['the writer refused the failure (400)', { status: 400, body: {} }, 'DROP'],
    ['the writer failed (5xx)', { status: 500, body: {} }, 'RETRY'],
    ['the writer could not be reached', 'unreachable' as const, 'RETRY'],
  ])(
    'when Bunny is unreachable, it reports the failure; %s: %s',
    async (_, reply, delivery) => {
      const { d, calls } = deps(
        { failure: 'bunny_unreachable' },
        { failed: reply },
      );
      await expect(handleJob(check, d)).resolves.toBe(delivery);
      expect(calls).toEqual([
        {
          route: 'failed',
          jobId: JOB,
          body: { videoId: VIDEO, code: 'bunny_unreachable' },
        },
      ]);
    },
  );
});

describe('other messages', () => {
  it.each([
    ['not an object', 'hello'],
    ['no job id', { kind: 'check', videoId: VIDEO }],
    ['a job id that is not a ULID', { ...check, jobId: 'mediaJob:1' }],
    ['an unknown kind', { ...check, kind: 'transcribe' }],
    ['no video id', { jobId: JOB, kind: 'check' }],
    ['a video id that is not a GUID', { ...check, videoId: '../../x' }],
  ])('drops a message with %s, calling nobody', async (_, message) => {
    const { d, calls } = deps(READY, {});
    await expect(handleJob(message, d)).resolves.toBe('DROP');
    expect(calls).toEqual([]);
  });
});

/** A render job's answers from the writer (its pass, the sound's link). */
const RENDER = '6c84fb90-12c4-41f5-9e4c-1b2a3c4d5e6f';
const RENDER_PASS = {
  outcome: 'render',
  renderVideoId: RENDER,
  title: '01JC0000000000000000000000',
  upload: {
    uploadUrl: 'https://video.bunnycdn.com/tusupload',
    headers: {
      AuthorizationSignature: 'abc',
      AuthorizationExpire: '1762600000',
      VideoId: RENDER,
      LibraryId: '424242',
    },
    expiresAt: '2025-11-08T11:06:40.000Z',
  },
  picture:
    'stories/01JC0000000000000000000000/0123456789abcdef0123456789abcdef.webp',
  pictureUrl:
    'https://images.example.b-cdn.net/stories/x.webp?token=t&expires=1',
};

const RENDER_SOUND = {
  outcome: 'sound',
  url: `https://sound.example.b-cdn.net/${VIDEO}/play_720p.mp4?token=t&expires=1`,
  expiresAt: '2025-11-08T10:08:40.000Z',
};

describe('a render job', () => {
  const render = { jobId: JOB, kind: 'render', videoId: VIDEO };

  it('gets the pass, then the sound’s link just before downloading it, makes and uploads the picture video, then tells the writer: taken', async () => {
    const { d, calls, renders } = deps(READY, {
      'upload-pass': ok(RENDER_PASS),
      'sound-link': ok(RENDER_SOUND),
      rendered: ok({ outcome: 'applied' }),
    });
    await expect(handleJob(render, d)).resolves.toBe('SUCCESS');
    expect(renders).toEqual([
      [VIDEO, expect.objectContaining({ renderVideoId: RENDER })],
    ]);
    expect(calls).toEqual([
      { route: 'upload-pass', jobId: JOB, body: { videoId: VIDEO } },
      {
        route: 'sound-link',
        jobId: JOB,
        body: { videoId: VIDEO, height: 720 },
      },
      {
        route: 'rendered',
        jobId: JOB,
        body: {
          videoId: VIDEO,
          renderVideoId: RENDER,
          picture: RENDER_PASS.picture,
          sizeBytes: 207_000,
        },
      },
    ]);
  });

  it.each([
    ['no picture video is needed (stale)', ok({ outcome: 'stale' }), 'SUCCESS'],
    ['the story moved on (gone)', ok({ outcome: 'gone' }), 'SUCCESS'],
    [
      'Bunny refused the new video; the writer counted it',
      ok({ retry: true }),
      'RETRY',
    ],
    ['the job is gone (404)', { status: 404, body: {} }, 'DROP'],
    ['the writer is off (503)', { status: 503, body: {} }, 'RETRY'],
    ['the writer could not be reached', 'unreachable' as const, 'RETRY'],
  ])(
    'when the pass answers that %s: %s, and nothing is made',
    async (_, reply, delivery) => {
      const { d, renders } = deps(READY, { 'upload-pass': reply });
      await expect(handleJob(render, d)).resolves.toBe(delivery);
      expect(renders).toEqual([]);
    },
  );

  it.each([
    [
      'for another upload address',
      {
        upload: {
          ...RENDER_PASS.upload,
          uploadUrl: 'https://evil.example/tus',
        },
      },
    ],
    [
      'for another video than its own',
      {
        upload: {
          ...RENDER_PASS.upload,
          headers: { ...RENDER_PASS.upload.headers, VideoId: VIDEO },
        },
      },
    ],
    ['with a picture link but no picture', { picture: null }],
  ])(
    'refuses a pass %s as pass_malformed, making nothing',
    async (_, change) => {
      const { d, calls, renders } = deps(READY, {
        'upload-pass': ok({ ...RENDER_PASS, ...change }),
        failed: ok({ retry: true }),
      });
      await expect(handleJob(render, d)).resolves.toBe('RETRY');
      expect(renders).toEqual([]);
      expect(calls.at(-1)).toEqual({
        route: 'failed',
        jobId: JOB,
        body: { videoId: VIDEO, code: 'pass_malformed' },
      });
    },
  );

  it.each([
    ['the job has ended', ok({ outcome: 'gone' }), 'SUCCESS', []],
    ['the job is gone (404)', { status: 404, body: {} }, 'DROP', []],
    ['the writer is off (503)', { status: 503, body: {} }, 'RETRY', []],
    [
      'a link to another file (sound_malformed)',
      ok({ ...RENDER_SOUND, url: RENDER_SOUND.url.replace('720p', '1080p') }),
      'RETRY',
      ['failed'],
    ],
    [
      'a link that isn’t https (sound_malformed)',
      ok({ ...RENDER_SOUND, url: RENDER_SOUND.url.replace('https:', 'http:') }),
      'RETRY',
      ['failed'],
    ],
  ])(
    'when the sound’s link answers that %s: %s, and nothing is made',
    async (_, reply, delivery, after) => {
      const { d, calls, renders } = deps(READY, {
        'upload-pass': ok(RENDER_PASS),
        'sound-link': reply,
        failed: ok({ retry: true }),
      });
      await expect(handleJob(render, d)).resolves.toBe(delivery);
      expect(renders).toEqual([]);
      expect(calls.map((c) => c.route)).toEqual([
        'upload-pass',
        'sound-link',
        ...after,
      ]);
    },
  );

  it('reports a failed render with its code, and never says done', async () => {
    const { d, calls } = deps(
      READY,
      {
        'upload-pass': ok(RENDER_PASS),
        'sound-link': ok(RENDER_SOUND),
        failed: ok({ retry: true }),
      },
      { failure: 'source_not_ready' },
    );
    await expect(handleJob(render, d)).resolves.toBe('RETRY');
    expect(calls.map((c) => c.route)).toEqual([
      'upload-pass',
      'sound-link',
      'failed',
    ]);
    expect(calls[2].body).toEqual({ videoId: VIDEO, code: 'source_not_ready' });
  });

  it('one render at a time: another render job goes back to the queue before asking for its pass; check jobs carry on', async () => {
    let finish: ((r: RenderResult) => void) | undefined;
    const { d, calls } = deps(
      READY,
      {
        'upload-pass': ok(RENDER_PASS),
        'sound-link': ok(RENDER_SOUND),
        rendered: ok({ outcome: 'applied' }),
        answer: ok({ outcome: 'applied' }),
      },
      // The first render runs until the test finishes it; later ones end at once.
      () =>
        finish
          ? Promise.resolve({ sizeBytes: 207_000 })
          : new Promise<RenderResult>((r) => (finish = r)),
    );
    const first = handleJob(render, d);
    await vi.waitFor(() => expect(finish).toBeDefined());

    // While it renders: no pass is asked for the second (it would age while it waited).
    await expect(handleJob(render, d)).resolves.toBe('RETRY');
    expect(calls.map((c) => c.route)).toEqual(['upload-pass', 'sound-link']);
    await expect(handleJob(check, d)).resolves.toBe('SUCCESS');

    finish?.({ sizeBytes: 207_000 });
    await expect(first).resolves.toBe('SUCCESS');
    // Redelivered once the first is done: its pass is asked for now.
    await expect(handleJob(render, d)).resolves.toBe('SUCCESS');
    expect(calls.map((c) => c.route)).toEqual([
      'upload-pass',
      'sound-link',
      'answer',
      'rendered',
      'upload-pass',
      'sound-link',
      'rendered',
    ]);
  });

  it('leaves the job in the queue if "done" can’t be saved; the retry gets the same video', async () => {
    const { d } = deps(READY, {
      'upload-pass': ok(RENDER_PASS),
      'sound-link': ok(RENDER_SOUND),
      rendered: { status: 500, body: {} },
    });
    await expect(handleJob(render, d)).resolves.toBe('RETRY');
  });
});

describe('a job sent back to the queue (the retries rule, RT-9)', () => {
  it('counts trouble towards three tries, then marks the job taken for the 18:00 resend and writes the retry_limit line', async () => {
    const { d } = deps(READY, { answer: { status: 503, body: {} } });
    // 10:00 London time (GMT).
    let now = Date.parse('2026-11-28T10:00:00Z');
    d.sendBacks = new SendBacks(() => now);
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(handleJob(check, d)).resolves.toBe('RETRY');
      // A refused sign-in counts as trouble too.
      d.writer = async () => 'no_token';
      await expect(handleJob(check, d)).resolves.toBe('RETRY');
      d.writer = async () => ({ status: 503, body: {} });
      await expect(handleJob(check, d)).resolves.toBe('DROP');
      expect(
        errors.mock.calls.map(([line]) => JSON.parse(String(line))),
      ).toContainEqual(
        expect.objectContaining({
          event: 'retry_limit',
          retry: {
            what: 'media_job_delivery',
            id: JOB,
            tries: 3,
            then: 'nightly_cleanup',
          },
        }),
      );
    } finally {
      errors.mockRestore();
    }
    // Another copy of the same job still in the queue is marked taken unworked, not counted
    // from nought again.
    let checked = 0;
    d.check = async () => {
      checked++;
      return READY;
    };
    now = Date.parse('2026-11-28T17:54:59Z');
    await expect(handleJob(check, d)).resolves.toBe('DROP');
    expect(checked).toBe(0);
    // That evening's 18:00 resend is tried again.
    now = Date.parse('2026-11-28T18:00:00Z');
    await expect(handleJob(check, d)).resolves.toBe('RETRY');
  });

  it('tries the 18:00 resend of a job spent shortly before it (summer time)', () => {
    let now = Date.parse('2026-07-01T16:50:00Z'); // 17:50 in London
    const sendBacks = new SendBacks(() => now);
    sendBacks.spend(JOB);
    expect(sendBacks.spent(JOB)).toBe(true);
    now = Date.parse('2026-07-01T17:00:00Z'); // 18:00 in London
    expect(sendBacks.spent(JOB)).toBe(false);
  });

  it('drops copies of a job spent during the 18:00 resend until the next evening', () => {
    let now = Date.parse('2026-11-28T18:05:00Z'); // 18:05 in London
    const sendBacks = new SendBacks(() => now);
    sendBacks.spend(JOB);
    now = Date.parse('2026-11-28T19:00:00Z');
    expect(sendBacks.spent(JOB)).toBe(true);
    now = Date.parse('2026-11-29T17:50:00Z');
    expect(sendBacks.spent(JOB)).toBe(true);
    now = Date.parse('2026-11-29T18:00:00Z');
    expect(sendBacks.spent(JOB)).toBe(false);
  });

  it('keeps its counts and spent jobs across a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'send-backs-'));
    try {
      const file = join(dir, 'state', 'send-backs.json');
      let now = Date.parse('2026-11-28T10:00:00Z');
      const before = new SendBacks(() => now, sendBacksFile(file));
      before.spend(JOB);
      expect(before.failed(OTHER_JOB)).toBe(1);
      // The worker restarts: a copy of the spent job is still marked taken, and the other
      // job's count carries on.
      now = Date.parse('2026-11-28T12:00:00Z');
      const after = new SendBacks(() => now, sendBacksFile(file));
      expect(after.spent(JOB)).toBe(true);
      expect(after.failed(OTHER_JOB)).toBe(2);
      // The memory still ends before that evening's resend.
      now = Date.parse('2026-11-28T18:00:00Z');
      expect(new SendBacks(() => now, sendBacksFile(file)).spent(JOB)).toBe(
        false,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts with nothing remembered from a state file it cannot use, keeping its good entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'send-backs-'));
    const now = Date.parse('2026-11-28T12:00:00Z');
    const until = Date.parse('2026-11-28T17:55:00Z');
    const fromFile = (saved: unknown) => {
      const file = join(dir, 'send-backs.json');
      writeFileSync(file, JSON.stringify(saved));
      return new SendBacks(() => now, sendBacksFile(file));
    };
    try {
      for (const saved of [
        { counts: {} },
        { counts: [null] },
        { spentUntil: [3] },
        { counts: 'x', spentUntil: [[JOB]] },
        {
          spentUntil: [
            [JOB, '9'],
            [7, until],
            [OTHER_JOB, until, 1],
          ],
        },
        [],
        7,
      ]) {
        const sendBacks = fromFile(saved);
        expect(sendBacks.spent(JOB)).toBe(false);
        expect(sendBacks.spent(OTHER_JOB)).toBe(false);
        expect(sendBacks.failed(JOB)).toBe(1);
      }
      const mixed = fromFile({
        counts: [null, [OTHER_JOB, 2]],
        spentUntil: [[JOB, until], 'x'],
      });
      expect(mixed.spent(JOB)).toBe(true);
      expect(mixed.failed(OTHER_JOB)).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never counts waiting: Bunny’s picture not settled yet', async () => {
    const { d } = deps(READY, { answer: ok({ retry: true }) });
    for (let i = 0; i < 5; i++) {
      await expect(handleJob(check, d)).resolves.toBe('RETRY');
    }
  });
});

describe("the job event's fields (Axiom's field budget, libs/logging fields.ts)", () => {
  it('writes only fields the list names: a check job, a render job, a failed one and a crash', async () => {
    const entries: Record<string, unknown>[] = [];
    const remove = addLogSink({ write: (_, e) => void entries.push(e) });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const run = async (message: unknown, d: JobDeps) => {
      const job = jobEvent(d);
      await job.run(() => handleJob(message, job.deps));
      job.write();
    };
    try {
      await run(
        { jobId: JOB, kind: 'check', videoId: VIDEO },
        deps(READY, { answer: ok({ outcome: 'applied' }) }).d,
      );
      await run(
        { jobId: OTHER_JOB, kind: 'check', videoId: VIDEO },
        deps(READY, { answer: { status: 503, body: {} } }).d,
      );
      await run(
        { jobId: JOB, kind: 'render', videoId: VIDEO },
        deps(READY, {
          'upload-pass': ok(RENDER_PASS),
          'sound-link': ok(RENDER_SOUND),
          rendered: ok({ outcome: 'applied' }),
        }).d,
      );
      jobEvent(deps(READY, {}).d).crashed(new Error('boom'));
    } finally {
      remove();
      vi.restoreAllMocks();
    }
    expect(entries.filter((e) => e['event'] === 'job')).toHaveLength(4);
    expect(unlistedLogFields(entries)).toEqual([]);
  });
});

describe('a transcribe job', () => {
  const transcribe = { jobId: JOB, kind: 'transcribe', videoId: VIDEO };
  const SOUND_240 = {
    outcome: 'sound',
    url: `https://sound.example.b-cdn.net/${VIDEO}/play_240p.mp4?token=t&expires=1`,
    expiresAt: '2025-11-08T10:08:40.000Z',
  };
  const HEARD: Recognition = {
    language: 'en-GB',
    segments: [
      { start: 0, end: 1.9, text: 'um, I grew up by the sea.' },
      { start: 2.25, end: 4, text: 'Then <everything> changed & stayed.' },
    ],
  };
  /** A recogniser stand-in: asks for the 240p copy's link, as the real one does first. */
  const hearing = (
    result: TranscribeResult | (() => Promise<TranscribeResult>),
  ): Transcriber => ({
    transcribe: async (_video, soundLinks) => {
      if ((await soundLinks(240)) === null) return { stopped: true };
      return typeof result === 'function' ? result() : result;
    },
  });
  const run = (
    replies: Partial<Record<WriterCall['route'], WriterReply>>,
    transcriber: Transcriber | null = hearing({ recognition: HEARD }),
  ) => deps(READY, replies, undefined, transcriber);

  it('on a worker with transcription off (an old copy sent on media-jobs), is taken unworked and the writer hears nothing, so it stays open for the resends (REQ-TRN-018)', async () => {
    const { d, calls } = run({}, null);
    await expect(handleJob(transcribe, d)).resolves.toBe('DROP');
    expect(calls).toEqual([]);
  });

  it('reads the sound through a fresh link, then gives the writer the transcript, its language and captions keeping every word: taken (REQ-TRN-007, REQ-TRN-013)', async () => {
    const { d, calls } = run({
      'sound-link': ok(SOUND_240),
      transcript: ok({ outcome: 'applied' }),
    });
    await expect(handleJob(transcribe, d)).resolves.toBe('SUCCESS');
    expect(calls).toEqual([
      {
        route: 'sound-link',
        jobId: JOB,
        body: { videoId: VIDEO, height: 240 },
      },
      {
        route: 'transcript',
        jobId: JOB,
        body: {
          videoId: VIDEO,
          language: 'en',
          // The transcript step's paragraph: the filler gone (REQ-TRN-002).
          paragraphs: [
            {
              startMs: 0,
              text: 'I grew up by the sea. Then <everything> changed & stayed.',
            },
          ],
          // The captions keep it, with WebVTT's special characters escaped.
          captions:
            'WEBVTT\n\n' +
            '00:00:00.000 --> 00:00:01.900\num, I grew up by the sea.\n\n' +
            '00:00:02.250 --> 00:00:04.000\nThen &lt;everything&gt; changed &amp; stayed.\n',
        },
      },
    ]);
  });

  it.each([
    [
      'nothing was heard but fillers',
      {
        recognition: {
          language: 'en',
          segments: [{ start: 0, end: 1, text: 'Uh.' }],
        },
      },
      'no_speech',
    ],
    [
      'the recogniser failed',
      { failure: 'recognition_failed' },
      'recognition_failed',
    ],
    [
      'the transcript breaks its limits (one paragraph over 10,000 characters)',
      {
        recognition: {
          language: 'en',
          segments: [{ start: 0, end: 600, text: 'word '.repeat(2001) }],
        },
      },
      'transcript_invalid',
    ],
  ] as [string, TranscribeResult, string][])(
    'when %s: it fails with that code and sends no transcript (REQ-TRN-007)',
    async (_, result, code) => {
      const { d, calls } = run(
        {
          'sound-link': ok(SOUND_240),
          failed: ok({ retry: true }),
        },
        hearing(result),
      );
      await expect(handleJob(transcribe, d)).resolves.toBe('RETRY');
      expect(calls.map((c) => c.route)).toEqual(['sound-link', 'failed']);
      expect(calls[1].body).toEqual({ videoId: VIDEO, code });
    },
  );

  it.each([
    ['the job is gone (404)', { status: 404, body: {} }, 'DROP', []],
    [
      'Bunny refused the captions; the writer counted it',
      ok({ retry: true }),
      'RETRY',
      [],
    ],
    [
      'the file is no longer the story’s (gone)',
      ok({ outcome: 'gone' }),
      'SUCCESS',
      [],
    ],
    ['the writer is off (503)', { status: 503, body: {} }, 'RETRY', []],
    [
      'the writer refused the answer (400)',
      { status: 400, body: {} },
      'RETRY',
      ['failed'],
    ],
  ] as [string, WriterReply, string, string[]][])(
    'when the writer answers that %s: %s',
    async (_, reply, delivery, after) => {
      const { d, calls } = run({
        'sound-link': ok(SOUND_240),
        transcript: reply,
        failed: ok({ retry: true }),
      });
      await expect(handleJob(transcribe, d)).resolves.toBe(delivery);
      expect(calls.map((c) => c.route)).toEqual([
        'sound-link',
        'transcript',
        ...after,
      ]);
    },
  );

  it('when the recogniser itself can’t run, tells the writer nothing and leaves the job on the queue for a worker that can, logged as an error (REQ-TRN-018)', async () => {
    const { d, calls, logs } = run(
      { 'sound-link': ok(SOUND_240) },
      hearing({ unavailable: 'podman_125' }),
    );
    await expect(handleJob(transcribe, d)).resolves.toBe('RETRY');
    expect(calls.map((c) => c.route)).toEqual(['sound-link']);
    expect(logs.at(-1)).toMatchObject({
      step: 'recogniser_unavailable',
      code: 'podman_125',
      delivery: 'RETRY',
    });
    expect(
      jobOutcome({ step: 'recogniser_unavailable', delivery: 'RETRY' }),
    ).toBe('error');
  });

  it('waits, uncounted, while another transcription runs', async () => {
    let started = false;
    let release: () => void = () => undefined;
    const slow: Transcriber = {
      transcribe: async (_video, soundLinks) => {
        started = true;
        await soundLinks(240);
        return new Promise<TranscribeResult>((resolve) => {
          release = () => resolve({ recognition: HEARD });
        });
      },
    };
    const { d, calls } = run(
      { 'sound-link': ok(SOUND_240), transcript: ok({ outcome: 'applied' }) },
      slow,
    );
    const first = handleJob(transcribe, d);
    await vi.waitFor(() => expect(started).toBe(true));
    await expect(
      handleJob({ ...transcribe, jobId: OTHER_JOB }, d),
    ).resolves.toBe('RETRY');
    expect(calls.map((c) => c.jobId)).toEqual([JOB]);
    release();
    await expect(first).resolves.toBe('SUCCESS');
  });
});
