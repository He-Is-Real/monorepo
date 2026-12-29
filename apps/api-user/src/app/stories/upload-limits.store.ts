import { runQuery } from '@heisreal/database';
import type { Role } from '@heisreal/roles';
import type { RecordId, SurrealQueryable } from 'surrealdb';
import type { UploadRequest } from './upload-request';

/**
 * How often a person may upload. The database doesn't know who is an Admin, so what it answers here
 * is everyone's limits, and an Admin's two (none per hour or 7 days) are taken off by their verified
 * sign-in. It refuses an upload over them itself (storyFile_attach), told of an Admin by the grant
 * (uploads.store.ts). Read on api-user's own login, for the person whose session is open.
 */

/** Whose uploads these are, and whether their verified sign-in says they are an Admin. */
export interface Uploader {
  user: RecordId;
  isAdmin: boolean;
}

/** `role`: the verified sign-in's (`AuthenticatedPerson.role`), never anything the request says. */
export function uploaderOf(user: RecordId, role: string | undefined): Uploader {
  return { user, isAdmin: role === ('Admin' satisfies Role) };
}

/** fn::limits::effective's answer: a limit left out (or null) doesn't apply to the person. */
export interface EffectiveLimits {
  openDraftsMax?: number | null;
  submissionsPer7Days?: number | null;
  uploadRequestsPerHour?: number | null;
  uploadsPer7Days?: number | null;
  videoMaxBytes: number;
  audioMaxBytes: number;
  mediaMaxSeconds: number;
}

/** Every limit that applies to the person now. `service`: api-user's own login. */
export async function effectiveLimits(
  service: SurrealQueryable,
  { user, isAdmin }: Uploader,
): Promise<EffectiveLimits> {
  const [limits] = (await runQuery(
    service,
    'RETURN fn::limits::effective($person)',
    { person: user },
  )) as [EffectiveLimits];
  if (!isAdmin) return limits;
  return { ...limits, uploadRequestsPerHour: null, uploadsPer7Days: null };
}

/**
 * When the person may next start an upload of `format`; undefined while they may now. `service`:
 * api-user's own login.
 */
export async function nextUploadAt(
  service: SurrealQueryable,
  { user, isAdmin }: Uploader,
  format: UploadRequest['format'],
): Promise<string | undefined> {
  if (isAdmin) return undefined;
  const [at] = (await runQuery(
    service,
    'RETURN fn::upload::next_allowed_at($person, $format)',
    { person: user, format },
  )) as [string | null | undefined];
  return at ? new Date(at).toISOString() : undefined;
}
