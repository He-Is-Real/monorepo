import { pageSentAt } from '@/lib/server-clock';
import { ApiUserProblem } from '@/lib/api-user';
import { decisionRefusal, waitWords } from './moderation-api';

// The "from" time never names a minute before the database's deadline, today or another day
// (Codex #221 rounds 1 and 2).
describe('decisionRefusal: approval waits', () => {
  const refusal = (availableAt: string) =>
    decisionRefusal(
      new ApiUserProblem({
        status: 409,
        code: 'media_recently_uploaded',
        availableAt,
      } as never),
      { primaryFormat: 'video' },
      'approve',
      null,
    ).message;

  afterEach(() => jest.useRealTimers());

  it('rounds a deadline later today up to the next minute', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-01T13:30:00Z'));
    expect(refusal('2026-11-01T14:05:59Z')).toBe(
      'The video is still being processed. You can approve it from 14:06.',
    );
  });

  it('rounds a deadline on another day up to the next minute too', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-01T23:30:00Z'));
    expect(refusal('2026-11-02T00:05:59Z')).toMatch(
      /2 November 2026 at 00:06\.$/,
    );
  });

  it('says the day unless it is today by our server’s clock, whatever the device’s is set to', () => {
    // Our server: 31 October. The device, a day fast: 1 November.
    jest.useFakeTimers().setSystemTime(new Date('2026-11-01T13:30:00Z'));
    pageSentAt(Date.parse('2026-10-31T13:30:00Z'));
    expect(refusal('2026-11-01T14:05:59Z')).toMatch(
      /1 November 2026 at 14:06\.$/,
    );
    expect(refusal('2026-10-31T14:05:59Z')).toMatch(/from 14:06\.$/);
  });
});

// MA4 D (Joel, 2026-12-29): an Admin may approve anyway while the upload link is live, told until
// when the file could still be replaced.
describe('decisionRefusal: the upload cooldown offers Approve anyway', () => {
  afterEach(() => jest.useRealTimers());

  it('offers it, with one sentence on until when the file could be replaced', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-01T13:30:00Z'));
    pageSentAt(Date.parse('2026-11-01T13:30:00Z'));
    expect(
      decisionRefusal(
        new ApiUserProblem({
          status: 409,
          code: 'media_recently_uploaded',
          availableAt: '2026-11-01T14:05:59Z',
        } as never),
        { primaryFormat: 'audio' },
        'show',
        null,
      ),
    ).toEqual({
      message:
        'The audio file is still being processed. You can show it again from 14:06.',
      anyway: true,
      anywayNote: 'The audio file could still be replaced until 14:06.',
    });
  });
});

describe('waitWords: what a story waits for, in the list and on its page', () => {
  afterEach(() => jest.useRealTimers());

  it('names the time alone today, and the day too on another day (REQ-MOD-172, REQ-MOD-189)', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-01T13:30:00Z'));
    pageSentAt(Date.parse('2026-11-01T13:30:00Z'));
    const words = (availableAt: string) =>
      waitWords(
        { primaryFormat: 'video' },
        { code: 'media_recently_uploaded', availableAt },
      );
    expect(words('2026-11-01T14:20:00Z')).toEqual({
      line: 'Can be approved from 14:20',
      sentence: 'It can be approved from 14:20.',
    });
    expect(words('2026-11-02T00:05:59Z').sentence).toBe(
      'It can be approved from 2 November 2026 at 00:06.',
    );
  });
});
