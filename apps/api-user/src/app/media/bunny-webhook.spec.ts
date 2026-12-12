import { createHmac } from 'node:crypto';
import { PubSub } from '@google-cloud/pubsub';
import {
  BunnyWebhookVerificationError,
  LONDON_PUBSUB,
  type MediaJob,
  type OrderedTopic,
  publishInOrder,
  routedJobs,
  verifyBunnySignature,
} from './bunny-webhook';

// Bunny's recipe (https://bunny.net/docs/stream-webhook): lowercase hex HMAC-SHA256 of the exact
// body bytes, keyed with the library's read-only API key, under version v1 / hmac-sha256.
const KEY = 'a1b2c3d4-read-only-library-key';
const BODY = Buffer.from(
  '{"VideoLibraryId":789855,"VideoGuid":"0f0e0d0c-0b0a-4908-8706-000000000001","Status":3,"EventId":"evt_1","Timestamp":"2026-11-06T10:00:00Z"}',
);
const sign = (key: string, body: Buffer) =>
  createHmac('sha256', key).update(body).digest('hex');
const SIGNED = {
  signature: sign(KEY, BODY),
  version: 'v1',
  algorithm: 'hmac-sha256',
};

describe('verifyBunnySignature (Bunny Stream webhooks)', () => {
  it('accepts a body signed with the read-only key', () => {
    expect(() => verifyBunnySignature(KEY, SIGNED, BODY)).not.toThrow();
  });

  it.each([
    [
      'another body',
      {
        body: Buffer.from(BODY.toString().replace('"Status":3', '"Status":5')),
      },
    ],
    [
      'the same JSON re-serialised',
      {
        body: Buffer.from(JSON.stringify(JSON.parse(BODY.toString()), null, 1)),
      },
    ],
    ['another library’s key', { key: 'another-library-read-only-key' }],
    [
      'the signature in upper case',
      { headers: { signature: SIGNED.signature.toUpperCase() } },
    ],
    ['no signature', { headers: { signature: undefined } }],
    [
      'a short signature',
      { headers: { signature: SIGNED.signature.slice(2) } },
    ],
    ['another signature version', { headers: { version: 'v2' } }],
    [
      'anything, while the key is empty',
      { key: '', headers: { signature: sign('', BODY) } },
    ],
    ['another algorithm', { headers: { algorithm: 'hmac-sha1' } }],
  ])(
    'refuses %s',
    (_, change: { body?: Buffer; key?: string; headers?: object }) => {
      expect(() =>
        verifyBunnySignature(
          change.key ?? KEY,
          { ...SIGNED, ...change.headers },
          change.body ?? BODY,
        ),
      ).toThrow(BunnyWebhookVerificationError);
    },
  );
});

describe('the media-jobs publisher', () => {
  // A host with no port made the client dial "host:undefined": every publish hung (2026-12-01).
  it('reaches the London endpoint on port 443 (REQ-SHR-012)', async () => {
    const config = await new PubSub({
      projectId: 'heisreal-test',
      apiEndpoint: LONDON_PUBSUB,
    }).getClientConfig();
    expect(config.servicePath).toBe('europe-west2-pubsub.googleapis.com');
    expect(config.port).toBe(443);
  });

  it('a publish abandoned at the cap that fails later never lets the story’s next two overtake each other (REQ-SHR-012)', async () => {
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

describe('the topic each job goes to', () => {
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
  const job = (kind: MediaJob['kind']): MediaJob => ({
    jobId: `job-${kind}`,
    kind,
    videoId: 'v1',
  });

  it('sends a story’s unsent transcribe job on its own topic and checks and renders on media-jobs (REQ-TRN-017)', async () => {
    const media = recording();
    const transcribe = recording();
    const jobs = routedJobs(media.topic, transcribe.topic);
    for (const kind of ['check', 'transcribe', 'render'] as const) {
      await jobs.publish(job(kind), 'story1');
    }
    expect(media.sent).toEqual([job('check'), job('render')]);
    expect(transcribe.sent).toEqual([job('transcribe')]);
  });

  it('never sends a transcribe job on media-jobs when its topic isn’t set (REQ-TRN-017)', async () => {
    const media = recording();
    const jobs = routedJobs(media.topic, null);
    await expect(jobs.publish(job('transcribe'), 'story1')).rejects.toThrow(
      'TRANSCRIBE_JOBS_TOPIC is not set',
    );
    expect(media.sent).toEqual([]);
  });
});
