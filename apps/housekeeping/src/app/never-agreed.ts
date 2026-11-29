import {
  ERASE_NEVER_AGREED,
  NEVER_AGREED_DUE,
  retryOnConflict,
  runQuery,
} from '@heisreal/database';
import type { Task, TaskContext, TaskResult } from './tasks';

/**
 * Joel 2026-11-28 RQ-58, 2026-11-29 NA-1: an account that never agreed to any version of the
 * terms of use is erased once it is 30 days old, with the "Delete my account" erasure
 * (fn::account::erase): its tombstone, the stub row, and its Clerk account queued
 * (pendingDeletion `clerk_user`), which the pending-deletions chore deletes. No warning is sent;
 * the person can sign up again with the same email (a new Clerk account). Someone who agreed to
 * an older version is never erased here.
 *
 * The database lets service:housekeeping see and erase only those rows (user's permissions and
 * user_never_agreed_erasure, schema-02-people.surql), so this only picks. The Clerk id is read
 * inside the erasure's transaction and never reaches this process; the log gets user record ids
 * only, as the pending-deletions chore's does.
 *
 * Races: agreeing to the terms and the erasure both write the user row, so of two at the same
 * moment one conflicts; the loser retries, and the erasure's retry finds the row no longer due.
 */

/** The oldest due accounts' user record ids, at most `limit`. */
async function due(
  ctx: Pick<TaskContext, 'db'>,
  limit: number,
): Promise<string[]> {
  const [ids] = (await runQuery(ctx.db, NEVER_AGREED_DUE, { limit })) as [
    string[],
  ];
  return ids ?? [];
}

/** Erases one, if it is still due. Answers whether it was erased. */
async function erase(
  ctx: Pick<TaskContext, 'db'>,
  id: string,
): Promise<boolean> {
  const [user] = await retryOnConflict(
    async () => {
      const results = await runQuery(ctx.db, ERASE_NEVER_AGREED, { id });
      return results[results.length - 2] as [unknown, string[]];
    },
    { record: `user:${id}` },
  );
  return user != null;
}

export const neverAgreedAccountsTask: Task = {
  name: 'never-agreed-accounts',
  async run(ctx): Promise<TaskResult> {
    const found = await due(ctx, ctx.maxDeletions + 1);
    const selected = found.slice(0, ctx.maxDeletions);
    const result: TaskResult = {
      selected,
      deleted: [],
      failed: [],
      more: found.length > ctx.maxDeletions,
    };
    if (ctx.dryRun) return result;
    for (const id of selected) {
      try {
        // Not erased: agreed, or erased otherwise, since it was picked. Not a failure.
        if (await erase(ctx, id)) result.deleted.push(id);
      } catch {
        result.failed.push(id);
      }
    }
    return result;
  },
};
