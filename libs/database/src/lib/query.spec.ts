import type { SurrealQueryable } from 'surrealdb';
import {
  DatabaseQueryError,
  isTransactionConflict,
  retryOnConflict,
  runQuery,
  trimmedTextLength,
} from './query';
import { requestHash } from './idempotency';

function db(responses: unknown[]) {
  return {
    query: vi.fn().mockReturnValue({
      json: () => ({ responses: async () => responses }),
    }),
  } as unknown as SurrealQueryable;
}

describe('runQuery', () => {
  it('returns every statement’s result', async () => {
    await expect(
      runQuery(
        db([
          { success: true, result: 1 },
          { success: true, result: [2] },
        ]),
        'x',
      ),
    ).resolves.toEqual([1, [2]]);
  });

  it('throws the root cause of a failed transaction, not "not executed"', async () => {
    const err = await runQuery(
      db([
        { success: true },
        {
          success: false,
          error: new Error(
            'The query was not executed due to a failed transaction',
          ),
        },
        {
          success: false,
          error: new Error('An error occurred: audit log is append-only'),
        },
      ]),
      'x',
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DatabaseQueryError);
    expect((err as DatabaseQueryError).message).toContain('append-only');
    expect((err as DatabaseQueryError).statement).toBe(2);
  });
});

describe('retryOnConflict', () => {
  const conflict = new Error(
    'Transaction conflict: Resource busy. This transaction can be retried',
  );

  it('re-runs the whole command on a retryable conflict', async () => {
    const work = vi
      .fn()
      .mockRejectedValueOnce(conflict)
      .mockResolvedValue('ok');
    await expect(retryOnConflict(work, { backoffMs: 1 })).resolves.toBe('ok');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('gives up after the bounded attempts, and never retries other errors', async () => {
    const always = vi.fn().mockRejectedValue(conflict);
    await expect(retryOnConflict(always, { backoffMs: 1 })).rejects.toBe(
      conflict,
    );
    expect(always).toHaveBeenCalledTimes(3);
    const other = vi.fn().mockRejectedValue(new Error('refused'));
    await expect(retryOnConflict(other)).rejects.toThrow('refused');
    expect(other).toHaveBeenCalledTimes(1);
    expect(isTransactionConflict(new Error('refused'))).toBe(false);
  });
});

describe('requestHash', () => {
  it('ignores key order but not values', () => {
    expect(requestHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(
      requestHash({ b: [1, { d: 3, c: 2 }], a: 1 }),
    );
    expect(requestHash({ a: 1 })).not.toBe(requestHash({ a: 2 }));
  });
});

// The API's copy of fn::text::trimmed_length: the same spaces stripped at each end, counted in
// characters, in time that grows with the text (CodeQL js/polynomial-redos: a regex end-trim took
// seconds on a long run of spaces followed by a letter).
describe('trimmedTextLength', () => {
  it.each([
    ['no text', undefined, 0],
    ['null', null, 0],
    ['only spaces', ' \n\t\u00A0\u3000\u2028\u2029\u0085\uFEFF', 0],
    ['spaces at both ends', '  \n abc \u0085\uFEFF', 3],
    ['spaces inside kept', '\u00A0a  b\u3000', 4],
    ['astral characters counted once', ' \u{1F600}x ', 2],
  ])('counts %s (REQ-SHR-036, REQ-SHR-037)', (_, text, length) => {
    expect(trimmedTextLength(text)).toBe(length);
  });

  it('counts a long run of spaces between letters at once (REQ-SHR-036)', () => {
    expect(trimmedTextLength(`a${' '.repeat(1_000_000)}b`)).toBe(1_000_002);
    expect(trimmedTextLength(`${' '.repeat(1_000_000)}b`)).toBe(1);
  });
});
