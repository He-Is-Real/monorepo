import { currentEvent, type WideEvent } from '@heisreal/logging/event';
import { DEFAULT_MAX_KEYS } from './sliding-window';

/**
 * Which refusals are logged for a group with `refusalLog: 'first'` (WES-5), in the services
 * and web's proxy (apps/web/src/proxy.ts): a caller's first in
 * each window, then nothing until the window has passed. Kept in memory per running copy, at
 * most `maxKeys` callers (the least recently logged goes first), no timers.
 */
export class FirstRefusals {
  /** Caller key → when its last logged refusal was, least recently logged first. */
  private readonly loggedAt = new Map<string, number>();

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number,
    private readonly maxKeys = DEFAULT_MAX_KEYS,
  ) {}

  /**
   * On the request's event, for a refused request: the first in the window is written without
   * the caller's address (REQ-LIM-021); any other is withheld. Answers whether it is written.
   * `event`: the current request's (the services'); web's proxy, which runs outside one, passes
   * its own.
   */
  mark(key: string, event: WideEvent | undefined = currentEvent()): boolean {
    const first = this.isFirst(key);
    if (first) event?.leaveOut('client.ip');
    else event?.withhold();
    return first;
  }

  private isFirst(key: string): boolean {
    const at = this.now();
    const last = this.loggedAt.get(key);
    if (last !== undefined && at - last < this.windowMs) return false;
    this.loggedAt.delete(key);
    this.loggedAt.set(key, at);
    for (const [oldest, when] of this.loggedAt) {
      if (this.loggedAt.size <= this.maxKeys && at - when < this.windowMs) {
        break;
      }
      this.loggedAt.delete(oldest);
    }
    return true;
  }
}
