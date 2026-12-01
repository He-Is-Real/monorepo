import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { londonEvening } from '@heisreal/logging';

/** mediaJob:<ulid>, the job's id the writer answers on (fn::media::queue_job). */
export const JOB_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * The retries rule for a job sent back to the queue (Joel, 2026-11-27: "count real failures
 * towards the same 3, then the nightly clean-up picks it up; do not count 'the worker is busy'").
 * Every delivery of a job that ends in RETRY for trouble counts here: the writer or the database
 * behind it couldn't be reached or answered 5xx (a restart), Google refused the worker's sign-in,
 * or the writer counted a failure. Not counted: waiting in line (another render holds the slot)
 * and the writer's "not yet" (Bunny hasn't settled a video's picture, or doesn't agree yet that a
 * video failed), which pass by themselves. At the third, the message is marked taken (DROP)
 * instead: the job stays open in the table, the 18:00 resend sends it again (at most three
 * evenings), and the shared ERROR line says so. The writer's own count (MAX_FAILURES) ends the job
 * as gave_up before this when every failure was counted there.
 *
 * A job whose tries ran out is remembered until a few minutes before the next 18:00 London-time
 * resend ({@link resendSuppressedUntil}), and any other copy of it the queue holds (a second send
 * of the same job) is marked taken at once instead of starting again from nought. The message
 * carries nothing that tells the 18:00 resend apart from such a copy, so the memory is by the
 * clock: it always ends before the next evening's resend, which is therefore always tried.
 *
 * Kept on this machine, not in the database (the job table can't be written while the database is
 * away): in memory, and in a small file ({@link sendBacksFile}) written at each change, so a worker
 * restart keeps both the counts and the spent jobs. Without the file (none given, or it can't be
 * read or written) the memory still works and a restart starts every count again, so a job may get
 * a few more tries, never fewer. At most {@link SendBacks.MAX_JOBS} jobs of each are remembered,
 * the oldest dropped.
 */
export class SendBacks {
  static readonly MAX_JOBS = 5000;
  private readonly counts = new Map<string, number>();
  /** Jobs whose tries ran out, and until when other copies are marked taken. */
  private readonly spentUntil = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly store?: SendBacksStore,
  ) {
    let saved: SendBacksSnapshot | null | undefined;
    try {
      saved = store?.load();
    } catch {
      return;
    }
    if (!saved || typeof saved !== 'object') return;
    const at = this.now();
    for (const [job, n] of savedEntries(saved.counts)) {
      if (Number.isInteger(n) && n > 0) this.counts.set(job, n);
    }
    for (const [job, until] of savedEntries(saved.spentUntil)) {
      if (until > at) this.spentUntil.set(job, until);
    }
  }

  /** Counts one try of `job` that ended in trouble; how many it has had. */
  failed(job: string): number {
    const n = (this.counts.get(job) ?? 0) + 1;
    this.counts.delete(job);
    this.counts.set(job, n);
    trim(this.counts);
    this.save();
    return n;
  }

  /** The job left the queue: forget its count. */
  forget(job: string): void {
    if (this.counts.delete(job)) this.save();
  }

  /** `job`'s tries ran out now. */
  spend(job: string): void {
    this.counts.delete(job);
    this.spentUntil.delete(job);
    this.spentUntil.set(job, resendSuppressedUntil(this.now()));
    trim(this.spentUntil);
    this.save();
  }

  /** Whether `job`'s tries ran out since the last evening resend began. */
  spent(job: string): boolean {
    const until = this.spentUntil.get(job);
    if (until === undefined) return false;
    if (this.now() < until) return true;
    this.spentUntil.delete(job);
    this.save();
    return false;
  }

  private save(): void {
    this.store?.save({
      counts: [...this.counts],
      spentUntil: [...this.spentUntil],
    });
  }
}

/**
 * A saved collection's well-formed entries ([job id, finite number]), at most the newest
 * {@link SendBacks.MAX_JOBS} (a Map saves oldest first). Anything else in the file (a
 * hand-edited or half-written one) is ignored, so it never stops the worker starting.
 */
function savedEntries(value: unknown): [string, number][] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(-SendBacks.MAX_JOBS)
    .filter(
      (e): e is [string, number] =>
        Array.isArray(e) &&
        e.length === 2 &&
        typeof e[0] === 'string' &&
        JOB_ID.test(e[0]) &&
        typeof e[1] === 'number' &&
        Number.isFinite(e[1]),
    );
}

/** Drops the oldest entries past {@link SendBacks.MAX_JOBS}. */
function trim(map: Map<string, number>): void {
  while (map.size > SendBacks.MAX_JOBS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

/** What {@link SendBacks} keeps across a restart: job ids (ULIDs) and numbers only. */
export interface SendBacksSnapshot {
  counts?: [string, number][];
  spentUntil?: [string, number][];
}

export interface SendBacksStore {
  /** The last snapshot saved, or null. */
  load(): SendBacksSnapshot | null;
  save(snapshot: SendBacksSnapshot): void;
}

/**
 * The snapshot in one file (0600), replaced whole at each change (a temporary name, then a
 * rename). Changes come only when a job goes back to the queue for trouble or leaves it after
 * that, so writes are rare. A file that can't be read is treated as none; a failed write is
 * skipped: the worker never fails or slows a job over it.
 */
export function sendBacksFile(path: string): SendBacksStore {
  return {
    load() {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
        return parsed && typeof parsed === 'object'
          ? (parsed as SendBacksSnapshot)
          : null;
      } catch {
        return null;
      }
    },
    save(snapshot) {
      const tmp = `${path}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(tmp, JSON.stringify(snapshot), { mode: 0o600 });
        renameSync(tmp, path);
      } catch {
        // Memory still holds it; only a restart before the next good write forgets.
      }
    },
  };
}

/** How long before the resend's hour a spent job's memory ends, so a slightly early run is tried. */
const RESEND_MARGIN_MS = 5 * 60 * 1000;

/**
 * When a job spent at `at` stops being marked taken: a few minutes before the first 18:00 London
 * time after `at` (the London evening sum is shared with the housekeeping: `londonEvening`,
 * @heisreal/logging). Spent at 17:00, the 18:00 resend is tried; spent at 18:05 (during that
 * evening's resend), copies are dropped until just before the next day's.
 */
export function resendSuppressedUntil(at: number): number {
  const today = londonEvening(at);
  return (today > at ? today : londonEvening(at, 1)) - RESEND_MARGIN_MS;
}
