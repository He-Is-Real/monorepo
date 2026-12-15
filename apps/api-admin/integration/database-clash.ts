import type { Surreal } from 'surrealdb';

/**
 * Makes the next `times` queries whose SurrealQL contains `part` answer with the database's own
 * retryable conflict, writing nothing; every other query reaches the real database. Several real
 * conflicts in a row would need writers timed to the millisecond. `met()` is how many it
 * answered so far; `stop()` ends it.
 *
 * Not vi.spyOn: it awaits what a mock returns, and a query runs each time it is awaited, so every
 * query passed on would run twice and conflict with itself.
 */
export function clashOn(db: Surreal, part: string, times = Infinity) {
  let met = 0;
  const real = db.query.bind(db) as (...args: unknown[]) => unknown;
  const error = new Error(
    'Transaction conflict: Resource busy. This transaction can be retried',
  );
  const answer = (...args: unknown[]) => {
    if (!String(args[0]).includes(part) || met >= times) return real(...args);
    met++;
    return {
      json: () => ({ responses: async () => [{ success: false, error }] }),
    };
  };
  Object.defineProperty(db, 'query', { value: answer, configurable: true });
  return {
    met: () => met,
    stop: () => {
      // The class's own method again.
      delete (db as Partial<Surreal>).query;
    },
  };
}

/** The answer to a clash that outlasts its tries: the contract's bare 5XX (`ServerError`). */
export const PLAIN_500 = {
  type: 'about:blank',
  title: 'Internal server error',
  status: 500,
};
