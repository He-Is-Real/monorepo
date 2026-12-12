import type { AddressInfo } from 'node:net';
import { LOG_SINKS, type LogSink } from '@heisreal/logging/event';
import {
  flushTracing,
  resetTracing,
  startTracing,
  type TracingOptions,
} from '@heisreal/logging/tracing';
import { BunnyStreamReader, checkAnswer } from './bunny';
import { subscriptions, workerServer } from './server';
import { RenderSlot } from './render-job';
import { SendBacks } from './send-backs';
import type { Transcriber } from './transcribe';
import { httpWriter } from './writer';

/**
 * The worker as Dapr sees it: a raw `media-jobs` message delivered over Dapr's HTTP contract goes
 * to Bunny (a fake) and on to the result writer (a fake), signed in with the ID token, and the
 * reply tells Dapr whether to mark it taken. No real GCP or Bunny.
 */
const JOB = '01JC00000000000000000000AB';
const VIDEO = '0f8fad5b-d9cb-469f-a165-70867728950e';
const STORY = '01JC0000000000000000000000';
const TOKEN = 'dapr-app-api-token-for-tests-0123456789';
const DAPR = { 'dapr-api-token': TOKEN };

async function start(
  writerStatus: number,
  writerBody: unknown,
  transcriber: Transcriber | null = null,
) {
  const writerCalls: { url: string; init: RequestInit }[] = [];
  const bunny = new BunnyStreamReader(
    '789855',
    async () => 'readonly-key-for-tests',
    async () =>
      new Response(
        JSON.stringify({
          status: 4,
          title: STORY,
          width: 720,
          height: 1280,
          length: 41,
          thumbnailFileName: 'thumbnail.jpg',
        }),
      ),
  );
  const writer = httpWriter(
    'https://workflow.example.run.app/',
    async () => 'id-token-for-tests',
    async (url, init) => {
      writerCalls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify(writerBody), { status: writerStatus });
    },
  );
  // The job events the worker writes (every sink gets the same lines).
  const logs: Record<string, unknown>[] = [];
  const capture: LogSink = { write: (_severity, entry) => logs.push(entry) };
  LOG_SINKS.push(capture);
  const server = workerServer(
    {
      check: (video) => checkAnswer(bunny, video),
      renderer: {
        render: async () => {
          throw new Error('no render here');
        },
      },
      renderSlot: new RenderSlot(),
      transcriber,
      transcribeSlot: new RenderSlot(),
      sendBacks: new SendBacks(),
      writer,
    },
    TOKEN,
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () =>
    new Promise<void>((r) =>
      server.close(() => {
        LOG_SINKS.splice(LOG_SINKS.indexOf(capture), 1);
        r();
      }),
    );
  return { base, server, writerCalls, logs, close };
}

/** How Dapr delivers a raw message: a CloudEvent with the bytes in data_base64. */
const delivery = (job: unknown) => ({
  id: 'dapr-1',
  source: 'media-worker',
  type: 'com.dapr.event.sent',
  specversion: '1.0',
  datacontenttype: 'application/octet-stream',
  data_base64: Buffer.from(JSON.stringify(job)).toString('base64'),
  topic: 'media-jobs',
  pubsubname: 'media-jobs',
});

describe('the worker under Dapr', () => {
  let stop: () => Promise<void> = async () => undefined;
  afterEach(() => stop());

  it('with transcription off, asks Dapr for media-jobs only, as raw messages, and takes nothing on the transcribe route (REQ-TRN-018)', async () => {
    const s = await start(200, {});
    stop = s.close;
    const res = await fetch(`${s.base}/dapr/subscribe`, { headers: DAPR });
    expect(await res.json()).toEqual([
      {
        pubsubname: 'media-jobs',
        topic: 'media-jobs',
        route: '/media-jobs',
        metadata: { rawPayload: 'true' },
      },
    ]);
    const posted = await fetch(`${s.base}/transcribe-jobs`, {
      method: 'POST',
      headers: DAPR,
      body: JSON.stringify(
        delivery({ jobId: JOB, kind: 'transcribe', videoId: VIDEO }),
      ),
    });
    expect(posted.status).toBe(404);
    expect(s.writerCalls).toEqual([]);
  });

  it('with transcription on, also asks Dapr for transcribe-jobs, from its own component (REQ-TRN-017, REQ-TRN-018)', async () => {
    const transcriber: Transcriber = {
      transcribe: async () => ({ failure: 'recognition_failed' }),
    };
    const s = await start(200, { retry: true }, transcriber);
    stop = s.close;
    const res = await fetch(`${s.base}/dapr/subscribe`, { headers: DAPR });
    expect(await res.json()).toEqual(subscriptions(true));
    expect(subscriptions(true)).toEqual([
      expect.objectContaining({
        pubsubname: 'media-jobs',
        topic: 'media-jobs',
      }),
      {
        pubsubname: 'transcribe-jobs',
        topic: 'transcribe-jobs',
        route: '/transcribe-jobs',
        metadata: { rawPayload: 'true' },
      },
    ]);
    // A transcribe job delivered on its route is worked (here it fails, and the writer counts it).
    const posted = await fetch(`${s.base}/transcribe-jobs`, {
      method: 'POST',
      headers: DAPR,
      body: JSON.stringify(
        delivery({ jobId: JOB, kind: 'transcribe', videoId: VIDEO }),
      ),
    });
    expect(await posted.json()).toEqual({ status: 'RETRY' });
    expect(s.writerCalls.map((c) => c.url)).toEqual([
      `https://workflow.example.run.app/v1/media-jobs/${JOB}/failed`,
    ]);
  });

  it('answers a check job at the writer, signed in, and marks it taken', async () => {
    const s = await start(200, { outcome: 'applied' });
    stop = s.close;
    const res = await fetch(`${s.base}/media-jobs`, {
      method: 'POST',
      headers: { ...DAPR, 'Content-Type': 'application/cloudevents+json' },
      body: JSON.stringify(
        delivery({ jobId: JOB, kind: 'check', videoId: VIDEO, eventId: 'e1' }),
      ),
    });
    expect(await res.json()).toEqual({ status: 'SUCCESS' });
    expect(s.writerCalls).toHaveLength(1);
    const [call] = s.writerCalls;
    expect(call.url).toBe(
      `https://workflow.example.run.app/v1/media-jobs/${JOB}/answer`,
    );
    expect(call.init.method).toBe('POST');
    expect((call.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer id-token-for-tests',
    );
    expect(JSON.parse(String(call.init.body))).toEqual({
      videoId: VIDEO,
      outcome: 'ready',
      title: STORY,
      width: 720,
      height: 1280,
      lengthSeconds: 41,
      thumbnailFileName: 'thumbnail.jpg',
    });
    // One job event: ids, steps and short codes only; its trace id went on to the writer.
    const events = s.logs.filter((l) => l['event'] === 'job');
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event).toMatchObject({
      severity: 'INFO',
      event: 'job',
      service: { name: 'media-worker' },
      outcome: 'ok',
      job: {
        id: JOB,
        name: 'media.check',
        video_id: VIDEO,
        event_id: 'e1',
        step: 'answered',
        code: 'ready:applied',
        delivery: 'SUCCESS',
        steps: [
          { name: 'check', outcome: 'ok', code: 'ready' },
          { name: 'answer', outcome: 'ok', status: 200 },
        ],
      },
    });
    const traceparent = (call.init.headers as Record<string, string>)[
      'traceparent'
    ];
    expect(traceparent.split('-')[1]).toBe(
      String(event['ref']).replace(/-/g, ''),
    );
  });

  it('leaves the job in the queue when the writer fails', async () => {
    const s = await start(503, { code: 'unavailable' });
    stop = s.close;
    const res = await fetch(`${s.base}/media-jobs`, {
      method: 'POST',
      headers: DAPR,
      body: JSON.stringify(
        delivery({ jobId: JOB, kind: 'check', videoId: VIDEO }),
      ),
    });
    expect(await res.json()).toEqual({ status: 'RETRY' });
    expect(s.logs.filter((l) => l['event'] === 'job')).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        outcome: 'error',
        error: { type: 'media_job', code: '503', retriable: true },
      }),
    ]);
  });

  it('drops a message it cannot read, calling nobody', async () => {
    const s = await start(200, {});
    stop = s.close;
    const res = await fetch(`${s.base}/media-jobs`, {
      method: 'POST',
      headers: DAPR,
      body: JSON.stringify({ data_base64: 'bm90IGpzb24=' }),
    });
    expect(await res.json()).toEqual({ status: 'DROP' });
    expect(s.writerCalls).toEqual([]);
  });

  it.each([
    ['no token', {}],
    ['a wrong token', { 'dapr-api-token': 'x'.repeat(40) }],
  ])(
    'refuses a call with %s (another program, or a web page posting to 127.0.0.1)',
    async (_, headers) => {
      const s = await start(200, { outcome: 'applied' });
      stop = s.close;
      const res = await fetch(`${s.base}/media-jobs`, {
        method: 'POST',
        headers,
        body: JSON.stringify(
          delivery({ jobId: JOB, kind: 'check', videoId: VIDEO }),
        ),
      });
      expect(res.status).toBe(401);
      expect(s.writerCalls).toEqual([]);
    },
  );
});

/** The spans as they leave the process (after cleanSpan): only what a test needs of each. */
type SentSpan = { name: string; traceId: string; parentSpanId?: string };

describe('a job in the trace of the request that queued it (LG-11)', () => {
  const sent: SentSpan[] = [];
  const exporter: NonNullable<TracingOptions['exporter']> = {
    export(spans, done) {
      for (const span of spans) {
        sent.push({
          name: span.name,
          traceId: span.spanContext().traceId,
          parentSpanId: span.parentSpanContext?.spanId,
        });
      }
      done({ code: 0 });
    },
    shutdown: async () => undefined,
  };
  let stop: () => Promise<void> = async () => undefined;

  beforeAll(() => {
    expect(
      startTracing({
        service: 'media-worker',
        exporter,
        scheduledDelayMillis: 1,
      }),
    ).toBe(true);
  });
  afterAll(() => resetTracing());
  beforeEach(() => {
    sent.length = 0;
  });
  afterEach(() => stop());

  async function run(job: Record<string, unknown>) {
    const s = await start(200, { outcome: 'applied' });
    stop = s.close;
    const res = await fetch(`${s.base}/media-jobs`, {
      method: 'POST',
      headers: DAPR,
      body: JSON.stringify(delivery(job)),
    });
    expect(await res.json()).toEqual({ status: 'SUCCESS' });
    await flushTracing();
    const events = s.logs.filter((l) => l['event'] === 'job');
    expect(events).toHaveLength(1);
    const traceparent = (
      s.writerCalls[0].init.headers as Record<string, string>
    )['traceparent'];
    return { event: events[0], traceparent };
  }

  const QUEUED_BY = '019ad2c4b7e07a3c9f1e2d3c4b5a6978';

  it('carries the message traceId on its job event, its span and its call to the writer (LG-11)', async () => {
    const { event, traceparent } = await run({
      jobId: JOB,
      kind: 'check',
      videoId: VIDEO,
      traceId: QUEUED_BY,
    });
    expect(event['ref']).toBe('019ad2c4-b7e0-7a3c-9f1e-2d3c4b5a6978');
    expect(traceparent.split('-')[1]).toBe(QUEUED_BY);
    const jobSpan = sent.find((span) => span.name === 'job media.check');
    // The job's span is in the queuing request's trace, as a root of it: no made-up parent.
    expect(jobSpan).toEqual({
      name: 'job media.check',
      traceId: QUEUED_BY,
      parentSpanId: undefined,
    });
    // The writer is called as a child of the job's span.
    expect(traceparent.split('-')[2]).not.toBe('00000000000000ff');
  });

  it.each([
    ['without a traceId (the 18:00 resend, an older sender)', {}],
    ['with a traceId that is not a trace id', { traceId: 'drop table; --' }],
    ['with an all-zero traceId', { traceId: '0'.repeat(32) }],
    ['with an upper-case traceId', { traceId: QUEUED_BY.toUpperCase() }],
  ])('still does a job %s, in a new trace (LG-11)', async (_, extra) => {
    const { event, traceparent } = await run({
      jobId: JOB,
      kind: 'check',
      videoId: VIDEO,
      ...extra,
    });
    const traceId = String(event['ref']).replace(/-/g, '');
    expect(traceId).toMatch(/^[0-9a-f]{12}7[0-9a-f]{19}$/); // a new UUID v7
    expect(traceId).not.toBe(QUEUED_BY);
    expect(traceparent.split('-')[1]).toBe(traceId);
    expect(sent.find((span) => span.name === 'job media.check')?.traceId).toBe(
      traceId,
    );
  });
});
