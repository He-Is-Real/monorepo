import { retryLimitFields } from '@heisreal/logging/event';
import type { BunnyCaptions } from '@heisreal/story-cards/captions';
import type { SurrealQueryable } from 'surrealdb';
import type { ClerkUsers } from './clerk';
import type { ImageZone } from './images';
import type { MediaJobs } from './media-jobs';
import type { StreamLibrary } from './stream';

/**
 * What each chore gets: the database as service:housekeeping, Bunny, Clerk and the images zone
 * (when their keys are set), and the run's limits.
 */
export interface TaskContext {
  db: SurrealQueryable;
  /** Bunny Stream, for orphan and queued video deletions; null: they wait. */
  stream: StreamLibrary | null;
  /**
   * Bunny's caption calls (the library key), for putting captions right (captions.ts); null or
   * absent: they wait.
   */
  captions?: BunnyCaptions | null;
  /** Clerk's users, for queued account deletions; null or absent: they wait. */
  clerk?: ClerkUsers | null;
  /** The images storage zone, for queued picture deletions; null or absent: they wait. */
  images?: ImageZone | null;
  /** The media-jobs topic, for the media resend; null or absent: it can't run. */
  mediaJobs?: MediaJobs | null;
  /** Only log what would be deleted. */
  dryRun: boolean;
  /**
   * At most this many deletions (or, for the media resend, sends) per chore per run. The
   * hand-run resend (media-resend-all) sends every open job, this many per database read.
   */
  maxDeletions: number;
  /** The run's clock (Bunny's dates are compared with it). */
  now: Date;
}

/** Counts and ids only: never a title, a name or any other personal data. */
export interface TaskResult {
  /** Selected for deletion this run (at most maxDeletions). */
  selected: string[];
  /** Deleted (empty in a dry run). */
  deleted: string[];
  /** Selected but not deleted because the call failed; the next run tries again. */
  failed: string[];
  /** More were eligible than maxDeletions allowed, or the listing was cut short. */
  more: boolean;
}

export interface Task {
  /** Kebab-case, for the logs. */
  name: string;
  /**
   * The chore writes its own wide event (`event: "job"`, the writing-logs skill) with its counts,
   * timings and outcome, so {@link runTasks} writes no line for it and only reads its exit
   * status from the result (failed ids, or a throw). Only `media-resend-all` so far.
   */
  ownEvent?: boolean;
  run(ctx: TaskContext): Promise<TaskResult>;
}

/**
 * One line per chore in the shared JSON log format (libs/logging): `severity` (INFO when left
 * out) and `message`, then the entry's own fields.
 */
export type Log = (entry: Record<string, unknown>) => void;

/**
 * A chore's failures for the night: each item is tried once a night and found again the next
 * (the retries rule, no change in tries), so its ERROR line carries the shared retry_limit
 * fields, `then: nightly_cleanup`, with the failed ids beside them.
 */
const choreFailed = (task: Task) =>
  retryLimitFields({
    what: `housekeeping_${task.name.replace(/-/g, '_')}`,
    tries: 1,
    then: 'nightly_cleanup',
  });

/**
 * Runs each chore in order; one failing doesn't stop the next. Answers 0 when every chore
 * finished with no failed deletion, else 1.
 */
export async function runTasks(
  tasks: readonly Task[],
  ctx: TaskContext,
  log: Log,
): Promise<number> {
  let code = 0;
  for (const task of tasks) {
    if (task.ownEvent) {
      const r = await task.run(ctx).catch(() => null);
      if (!r || r.failed.length) code = 1;
      continue;
    }
    try {
      const r = await task.run(ctx);
      log({
        ...(r.failed.length
          ? {
              severity: 'ERROR',
              message: `${task.name}: some deletions failed`,
              ...choreFailed(task),
            }
          : { message: `${task.name}: done` }),
        task: task.name,
        dryRun: ctx.dryRun,
        selected: r.selected.length,
        deleted: r.deleted.length,
        failed: r.failed.length,
        more: r.more,
        ids: ctx.dryRun ? r.selected : r.deleted,
        ...(r.failed.length ? { failedIds: r.failed } : {}),
      });
      if (r.failed.length) code = 1;
    } catch (err) {
      code = 1;
      log({
        severity: 'ERROR',
        message: `${task.name}: failed`,
        ...choreFailed(task),
        task: task.name,
        dryRun: ctx.dryRun,
        error: (err as Error).message,
      });
    }
  }
  return code;
}
