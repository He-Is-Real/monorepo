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
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const publish = async (job: RatingJob) => {
      if (job.subject.id === 's1') throw new Error('unreachable');
    };
    expect(await publishRatingJobs({ mode: 'all', publish }, jobs)).toBe(1);
    vi.restoreAllMocks();
  });

  it('is off unless the environment says otherwise, and refuses a word it doesn’t know', () => {
    expect(ratingQueueFromEnv({}).mode).toBe('off');
    expect(() => ratingQueueFromEnv({ AI_CHECK: 'on' })).toThrow('AI_CHECK');
    expect(() => ratingQueueFromEnv({ AI_CHECK: 'all' })).toThrow(
      'RATING_JOBS_TOPIC',
    );
  });
});
