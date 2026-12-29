import { runQuery } from '@heisreal/database';
import type { Role } from '@heisreal/roles';
import type { RecordId, SurrealQueryable } from 'surrealdb';
import type { UploadRequest } from './upload-request';

/**
 * How often a person may upload. The database doesn't know who is an Admin, so what it answers here
 * is everyone's limits, and an Admin's two (none per hour or 7 days) are taken off by their verified
 * sign-in. It refuses an upload over them itself (storyFile_attach), told of an Admin by the grant
 * (uploads.store.ts). Read in the person's own session.
 */

/** Whose uploads these are, and whether their verified sign-in says they are an Admin. */
export interface Uploader {
  user: RecordId;
  isAdmin: boolean;
}

/** `role`: the verified sign-in's (`AuthenticatedPerson.role`), never anything the request says. */
export function isAdmin(role: string | undefined): boolean {
  return role === ('Admin' satisfies Role);
}

export function uploaderOf(user: RecordId, role: string | undefined): Uploader {
  return { user, isAdmin: isAdmin(role) };
}

/** `limits` (fn::limits::effective) as they apply to the person: without an Admin's two. */
export function withoutAdmins<T extends object>(
  limits: T,
  isAdmin: boolean,
): T & {
  uploadRequestsPerHour?: number | null;
  uploadsPer7Days?: number | null;
} {
  if (!isAdmin) return limits;
  return { ...limits, uploadRequestsPerHour: null, uploadsPer7Days: null };
}

/**
 * When the person may next start an upload of `format`; undefined while they may now: always, for an
 * Admin.
 */
export async function nextUploadAt(
  person: SurrealQueryable,
  isAdmin: boolean,
  format: UploadRequest['format'],
): Promise<string | undefined> {
  if (isAdmin) return undefined;
  const [at] = (await runQuery(
    person,
    'RETURN fn::upload::next_allowed_at($auth, $format)',
    { format },
  )) as [string | null | undefined];
  return at ? new Date(at).toISOString() : undefined;
}
