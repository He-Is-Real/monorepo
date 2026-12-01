import { createHmac } from 'node:crypto';
import { PubSub } from '@google-cloud/pubsub';
import {
  BunnyWebhookVerificationError,
  LONDON_PUBSUB,
  type OrderedTopic,
  publishInOrder,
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

  it('resumes the story’s key when a publish it stopped waiting for fails later (REQ-SHR-012)', async () => {
    vi.useFakeTimers();
    try {
      let fail: (err: Error) => void = () => undefined;
      const topic = {
        publishMessage: vi.fn(
          () => new Promise<string>((_, reject) => (fail = reject)),
        ),
        resumePublishing: vi.fn(),
      };
      const job = { jobId: 'j1', kind: 'check' as const, videoId: 'v1' };
      const published = publishInOrder(
        topic as unknown as OrderedTopic,
        job,
        'story1',
        10_000,
      );
      const outcome = expect(published).rejects.toThrow('timed out');
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;
      topic.resumePublishing.mockClear();
      // The client pauses the key only now, when the publish itself fails.
      fail(new Error('DEADLINE_EXCEEDED'));
      await vi.runAllTimersAsync();
      expect(topic.resumePublishing).toHaveBeenCalledWith('story1');
    } finally {
      vi.useRealTimers();
    }
  });
});
