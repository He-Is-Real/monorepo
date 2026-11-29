import { createHash } from 'node:crypto';
import { MAX_TRIES } from '@heisreal/logging';
import { writeRetryLimit } from '@heisreal/logging/event';

/**
 * Why an account is erased, one per caller. `account_deleted` is "Delete my account" (also
 * how a person withdraws all consent, plan 4e): the Clerk account is queued for deletion too;
 * `terms_never_agreed` is the nightly housekeeping's erasure of an account that never agreed to
 * the terms of use, 30 days after it was made (Joel 2026-11-28 RQ-58): queued the same way;
 * `clerk_user_deleted` is Clerk's `user.deleted` webhook: Clerk has already deleted it. Not
 * stored anywhere (an erased account is just `status = 'deleted'`).
 */
export type ErasureReason =
  'account_deleted' | 'clerk_user_deleted' | 'terms_never_agreed';

/**
 * The fence a Clerk id's first sign-in and its erasure both write (`fence:identity-<sha256>`,
 * schema-01-system.surql), named in the logs when two of them conflict: the record they fought
 * over. The same fingerprint as the database's `crypto::sha256($clerkUserId)`.
 */
export function identityFence(clerkUserId: string): string {
  return `fence:identity-${createHash('sha256').update(clerkUserId).digest('hex')}`;
}

/**
 * EraseAccount, run by api-user on its own service login in one transaction
 * (the steps are in schema-02-people.surql, above `fn::account::erase`). Bind `$clerkUserId` and `$reason`. The work is the
 * schema's `fn::account::erase` (the tombstone, the queued deletions outside the database, the
 * stories and everything else of the person's, and the stub user row, `status = 'deleted'`,
 * without its agreements).
 *
 * Idempotent: a person already erased (or never known) leaves only the tombstone, which is
 * already there. A run that loses a race to another write fails at commit and must be retried
 * (`retryOnConflict`): the retry erases that write too. Its second-to-last result is
 * `[user, pending]`: the erased user (or NONE) and the keys of the `pendingDeletion`
 * rows it wrote.
 */
export const ERASE_ACCOUNT = `
  BEGIN TRANSACTION;
  LET $erased = fn::account::erase($clerkUserId, $reason);
  $erased;
  COMMIT TRANSACTION;`;

/**
 * Accounts that never agreed to any version of the terms of use and were made more than 30 days
 * ago (Joel 2026-11-28 RQ-58, 2026-11-29 NA-1; `fn::account::never_agreed_due`), the oldest
 * first: their user record ids, at most `$limit`. Run on housekeeping's login, whose user rule
 * shows it no other row. Someone who agreed to an older version is never one of them.
 */
export const NEVER_AGREED_DUE = `
  SELECT VALUE record::id(id) FROM user
    WHERE termsOfUse = NONE AND status != 'deleted'
      AND createdAt < fn::account::never_agreed_before()
    ORDER BY createdAt ASC LIMIT $limit`;

/**
 * Erases one of those accounts (bind `$id`, a user record id) with {@link ERASE_ACCOUNT}'s
 * `fn::account::erase`, on housekeeping's login, in one transaction: the tombstone, the Clerk
 * account queued (`pendingDeletion` `clerk_user`, which the nightly pending-deletions chore
 * deletes) and the stub row. The Clerk id is read inside the transaction and never leaves the
 * database. A row no longer due (it agreed, or was erased, since it was picked) is invisible to
 * that login, so nothing is done. Its second-to-last result is `[user, pending]`, or `[NONE, []]`.
 */
export const ERASE_NEVER_AGREED = `
  BEGIN TRANSACTION;
  LET $clerk = (SELECT VALUE clerkUserId FROM ONLY type::record('user', $id));
  LET $erased = IF $clerk != NONE { fn::account::erase($clerk, 'terms_never_agreed') }
    ELSE { [NONE, []] };
  $erased;
  COMMIT TRANSACTION;`;

/** A deletion outside the database that was queued: `pendingDeletion`. */
export interface PendingDeletion {
  key: string;
  kind: 'bunny_video' | 'image' | 'clerk_user';
  ref: string;
  /** How many tries have failed so far (each failure adds one: {@link PENDING_DELETION_FAILED}). */
  attempts: number;
}

/**
 * Queued deletions due for a try, of the kinds the caller can delete: the ones that have waited
 * longest for their next try first, so rows that keep failing (pushed back each time) never hold
 * up the others. Bind `$kinds`, `$limit` and `$keys`: an array for only those (one erasure's
 * own), or null for any.
 */
export const PENDING_DELETIONS_DUE = `
  SELECT record::id(id) AS key, kind, ref, attempts, nextAttemptAt FROM pendingDeletion
    WHERE nextAttemptAt <= time::now() AND kind IN $kinds
      AND (!type::is_array($keys) OR record::id(id) IN $keys)
    ORDER BY nextAttemptAt LIMIT $limit`;

/**
 * One queued deletion is done (bind `$key`): the row goes, or, for a picture folder whose final
 * pass is still to come (a PUT link signed before the story's delete may still be used), it is due
 * again then (fn::erasure::pending_done; the database refuses an earlier removal).
 */
export const PENDING_DELETION_DONE = `fn::erasure::pending_done($key)`;

/** One try failed (bind `$key`): it counts, and the row waits (fn::erasure::retry_after). */
export const PENDING_DELETION_FAILED = `
  UPDATE type::record('pendingDeletion', $key)
    SET attempts += 1, nextAttemptAt = time::now() + fn::erasure::retry_after(attempts)
    RETURN NONE`;

/**
 * A queued deletion failed again (the retries rule, kind 3, a duty that must finish). It
 * keeps being tried, nightly and slowly, for ever; from its third failure on, every failure also
 * writes the shared ERROR line, `then: keeps_trying`, so a developer can see what is stuck.
 * `row.attempts`: the failures before this one.
 */
export function pendingDeletionFailed(row: PendingDeletion): void {
  const tries = (row.attempts ?? 0) + 1;
  if (tries < MAX_TRIES) return;
  writeRetryLimit({
    what: `pending_deletion_${row.kind}`,
    id: row.key,
    tries,
    then: 'keeps_trying',
  });
}
