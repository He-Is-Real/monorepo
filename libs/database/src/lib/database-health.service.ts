import { Inject, Injectable } from '@nestjs/common';
import { currentEvent, timeDb } from '@heisreal/logging/event';
import { withTimeout } from '@heisreal/secrets';
import type { Surreal } from 'surrealdb';
import { SURREAL } from './database.constants';

export type DatabaseStatus = 'up' | 'down';

/** A health check must answer quickly: while the SDK is reconnecting, queries wait indefinitely. */
export const HEALTH_CHECK_TIMEOUT_MS = 2000;

@Injectable()
export class DatabaseHealthService {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * Runs a trivial authenticated query, so both reachability and the service's credentials are
   * verified. Timed on the request's event (`db`, as `health`); a failure is a field on that
   * event, `error.name` (its kind: `TimeoutError` or the SDK's error name, never its text), not a
   * line of its own (SB31; the writing-logs skill: lines inside a request are folded into its
   * event). The health route records the rest of the failure (`error.type`, `code`).
   */
  async check(timeoutMs = HEALTH_CHECK_TIMEOUT_MS): Promise<DatabaseStatus> {
    try {
      await timeDb('health', () =>
        withTimeout(
          this.db.query('RETURN true'),
          timeoutMs,
          'Database health check',
        ),
      );
      return 'up';
    } catch (err) {
      currentEvent()?.set({
        error: { name: err instanceof Error ? err.name : 'Error' },
      });
      return 'down';
    }
  }
}
