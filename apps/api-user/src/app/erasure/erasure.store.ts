import { runQuery } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';

/** Whether Clerk's webhook delivery `svixId` was handled already (its idempotency key is kept). */
export async function svixSeen(
  db: SurrealQueryable,
  svixId: string,
): Promise<boolean> {
  const [found] = (await runQuery(
    db,
    `SELECT VALUE id FROM type::record('idempotencyKey', ['api-user', 'svix', $svixId])`,
    { svixId },
  )) as [unknown[]];
  return found.length > 0;
}

/** Records Clerk's webhook delivery `svixId` as handled, so a redelivery does nothing. */
export async function rememberSvix(
  db: SurrealQueryable,
  svixId: string,
): Promise<void> {
  await runQuery(
    db,
    `UPSERT type::record('idempotencyKey', ['api-user', 'svix', $svixId])
         SET requestHash = 'clerk.user.deleted', status = 204 RETURN NONE`,
    { svixId },
  );
}
