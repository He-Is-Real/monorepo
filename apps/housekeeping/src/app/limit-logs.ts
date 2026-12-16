import { retryOnConflict, runQuery } from '@heisreal/database';
import type { Task, TaskContext, TaskResult } from './tasks';

/**
 * The records the submission and upload limits count from (submissionLog, uploadLog), once they are
 * over 7 days old and count for nothing (TC19). A person's next submission or upload deletes their
 * own old ones too; this deletes those of someone who never comes back. The database lets
 * service:housekeeping read and delete only entries that old (schema-06-settings-and-logs.surql),
 * so this query only picks.
 *
 * An entry is a tiny row, so a run deletes up to `ENTRIES_PER_DELETION` times maxDeletions of them,
 * in batches of maxDeletions. Its id is random and says nothing of the person.
 */
const ENTRIES_PER_DELETION = 20;
const OLD = `at <= time::now() - 7d`;

/** The oldest due entries' ids, at most `limit`. */
async function oldEntries(
  ctx: Pick<TaskContext, 'db'>,
  limit: number,
): Promise<string[]> {
  const [found] = (await runQuery(
    ctx.db,
    `SELECT <string> id AS key, at FROM submissionLog, uploadLog WHERE ${OLD}
       ORDER BY at LIMIT $limit`,
    { limit },
  )) as [{ key: string }[]];
  return (found ?? []).map((r) => r.key);
}

/** Deletes these entries. Answers the ones deleted. */
async function deleteEntries(
  ctx: Pick<TaskContext, 'db'>,
  keys: string[],
): Promise<string[]> {
  // Each delete bumps its person's fence, so it may conflict with that person's own write at the
  // same moment: the retry checks again.
  const results = await retryOnConflict(() =>
    runQuery(
      ctx.db,
      `LET $ids = $keys.map(|$k| <record> $k);
       DELETE $ids WHERE ${OLD} RETURN BEFORE`,
      { keys },
    ),
  );
  return ((results.at(-1) as { id: string }[]) ?? []).map((r) => String(r.id));
}

export const oldLimitLogsTask: Task = {
  name: 'old-limit-logs',
  async run(ctx): Promise<TaskResult> {
    const max = ctx.maxDeletions * ENTRIES_PER_DELETION;
    const found = await oldEntries(ctx, max + 1);
    const selected = found.slice(0, max);
    const result: TaskResult = {
      selected,
      deleted: [],
      failed: [],
      more: found.length > max,
    };
    if (ctx.dryRun) return result;
    for (let i = 0; i < selected.length; i += ctx.maxDeletions) {
      const batch = selected.slice(i, i + ctx.maxDeletions);
      try {
        result.deleted.push(...(await deleteEntries(ctx, batch)));
      } catch {
        result.failed.push(...batch);
      }
    }
    return result;
  },
};
