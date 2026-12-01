import { PubSub } from '@google-cloud/pubsub';
import { LONDON_PUBSUB, publishInOrder } from './media-queue';

describe('the media-jobs publisher', () => {
  // A host with no port made the client dial "host:undefined": every publish hung (2026-12-01).
  it('reaches the London endpoint on port 443 (REQ-SHR-105)', async () => {
    const config = await new PubSub({
      projectId: 'heisreal-test',
      apiEndpoint: LONDON_PUBSUB,
    }).getClientConfig();
    expect(config.servicePath).toBe('europe-west2-pubsub.googleapis.com');
    expect(config.port).toBe(443);
  });

  it('a publish abandoned at the cap that fails later never lets the story’s next two overtake each other (REQ-SHR-105)', async () => {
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
