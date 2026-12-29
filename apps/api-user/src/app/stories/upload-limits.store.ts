import { runQuery } from '@heisreal/database';
import type { Role } from '@heisreal/roles';
import type { RecordId, SurrealQueryable } from 'surrealdb';
import type { UploadRequest } from './upload-request';

/**
 * How often a person may upload. An Admin has no hourly or weekly upload limit, and the database
 * takes that only from api-user's own login (fn::limits::effective), so these are read on it, for
 * the person whose session is open, never in that session. The database is told only of an Admin:
 * for anyone else the functions are called as before, so a release that starts the servers before
 * it updates the database (He-Is-Real/project#360) leaves everyone else's uploads working.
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
    `RETURN fn::limits::effective($person${isAdmin ? ', true' : ''})`,
    { person: user },
  )) as [EffectiveLimits];
  return limits;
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
  const [at] = (await runQuery(
    service,
    `RETURN fn::upload::next_allowed_at($person, $format${isAdmin ? ', true' : ''})`,
    { person: user, format },
  )) as [string | null | undefined];
  return at ? new Date(at).toISOString() : undefined;
}
