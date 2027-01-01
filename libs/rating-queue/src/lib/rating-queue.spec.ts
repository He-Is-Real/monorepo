import { PubSub } from '@google-cloud/pubsub';
import {
  type AiCheckMode,
  publishRatingJobs,
  ratingQueueFromEnv,
} from './rating-queue';
import { newRatingId, type RatingJob } from './rating-job';

const jobs: RatingJob[] = [
  { ratingId: newRatingId(), subject: { kind: 'story', id: 's1' } },
  { ratingId: newRatingId(), subject: { kind: 'testStory', id: 't1' } },
];

describe('asking the AI check for ratings', () => {
  it.each<[AiCheckMode, string[]]>([
    ['off', []],
    ['test-stories', ['t1']],
    ['all', ['s1', 't1']],
  ])('with the switch at %s sends only %j', async (mode, expected) => {
    const sent: string[] = [];
    const publish = async (job: RatingJob) => void sent.push(job.subject.id);
    expect(await publishRatingJobs({ mode, publish }, jobs)).toBe(
      expected.length,
    );
    expect(sent).toEqual(expected);
  });

  it('never fails the work that asked: a job that can’t be sent is left out of the count', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error'] as const)
      vi.spyOn(console, level).mockImplementation(
        (line) => void lines.push(String(line)),
      );
    const publish = async (job: RatingJob) => {
      if (job.subject.id === 's1') throw new Error('unreachable');
    };
    expect(await publishRatingJobs({ mode: 'all', publish }, jobs)).toBe(1);
    vi.restoreAllMocks();
    expect(lines.join()).toMatch(/"severity":"WARNING".*"unsent_count":1/);
  });

  it('sends the ids alone, and tries once: a rating counted as unsent is never made later', async () => {
    const calls: { data: unknown; retry: unknown }[] = [];
    vi.spyOn(PubSub.prototype, 'request').mockImplementation(((
      config: {
        reqOpts: { messages: { data: Buffer }[] };
        gaxOpts: { retry?: unknown };
      },
      callback: (err: null, answer: object) => void,
    ) => {
      calls.push({
        data: JSON.parse(config.reqOpts.messages[0].data.toString()),
        retry: config.gaxOpts.retry,
      });
      callback(null, { messageIds: ['m'] });
    }) as never);
    const queue = ratingQueueFromEnv({
      AI_CHECK: 'all',
      RATING_JOBS_TOPIC: 'rating-jobs',
      GCP_PROJECT: 'heisreal-test',
    });
    const ratingId = newRatingId();
    const more = {
      ratingId,
      subject: { kind: 'testStory' as const, id: 't1', note: 'private' },
      configId: 'c1',
      title: 'private',
    };
    expect(await publishRatingJobs(queue, [more])).toBe(1);
    vi.restoreAllMocks();
    expect(calls).toEqual([
      {
        data: {
          ratingId,
          subject: { kind: 'testStory', id: 't1' },
          configId: 'c1',
        },
        retry: null,
      },
    ]);
  });

  it('is off unless the environment says otherwise, and refuses a word it doesn’t know', () => {
    expect(ratingQueueFromEnv({}).mode).toBe('off');
    expect(() => ratingQueueFromEnv({ AI_CHECK: 'on' })).toThrow('AI_CHECK');
    expect(() => ratingQueueFromEnv({ AI_CHECK: 'all' })).toThrow(
      'RATING_JOBS_TOPIC',
    );
  });
});
