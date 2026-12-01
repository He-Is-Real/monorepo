import { runQuery } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';
import { type Agreements, readAgreements } from './agreements';

/** The contract's `Account` (components.yaml). */
export interface Account extends Agreements {
  id: string;
  version: null;
  role: string;
  createdAt: string;
}

/**
 * The signed-in person's account, read in their own session, with `role` from their verified
 * token.
 */
export async function readAccount(
  person: SurrealQueryable,
  role: string,
): Promise<Account> {
  const [user] = (await runQuery(
    person,
    'SELECT <string> record::id(id) AS id, createdAt FROM ONLY $auth',
  )) as [{ id: string; createdAt: string } | undefined];
  // The session opened as this person, so their row exists; checked anyway, fail closed.
  if (!user) throw new Error('The signed-in person’s user row is missing');
  return {
    id: user.id,
    version: null,
    role,
    createdAt: new Date(user.createdAt).toISOString(),
    // Plan 4e: whether the person must agree to the terms of use before using the account,
    // and to the testimony consent before their next story (the database's own pointers).
    ...(await readAgreements(person)),
  };
}
