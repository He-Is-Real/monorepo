import { PubSub } from '@google-cloud/pubsub';
import {
  LONDON_PUBSUB,
  type OrderedTopic,
  publishInOrder,
} from './media-queue';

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

  it('resumes the story’s key when a publish it stopped waiting for fails later (REQ-SHR-105)', async () => {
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
