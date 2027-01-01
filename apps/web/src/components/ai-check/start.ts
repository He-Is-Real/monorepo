import { type Dispatch, type SetStateAction, useEffect } from 'react';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import { type CurrentConfig, paths, read } from './admin-api';
import { type Form, formOf } from './config-model';
import { draftOf, type StoredDraft } from './draft-keeper';
import type { Happened, Status } from './save-step';

/** What the page starts from. */
export interface Start {
  /** Goes up each time the page starts again. */
  at: number;
  /** The version in use; null before the first is saved. */
  saved: CurrentConfig | null;
  form: Form;
  /** The draft api-admin gives back, whether or not the page shows it. */
  draft: StoredDraft | null;
  notice: Happened | null;
}

/** What the page on show stands on, for a read made when it is shown again. */
export interface Standpoint {
  client: ApiUser;
  /** The id of the version it shows as the one in use. */
  version: string | undefined;
  /** The newest draft it knows api-admin has. */
  draft: StoredDraft | null;
  /** It has changes that a newer version would take away. */
  isTyped: boolean;
  /** Says that there is a newer version, and asks to reload. */
  askToReload: () => void;
}

/** The version in use, or null before the first is saved (`404 no_configuration`). */
export async function current(client: ApiUser): Promise<CurrentConfig | null> {
  try {
    return await read<CurrentConfig>(client, paths.current);
  } catch (err) {
    if (err instanceof ApiUserProblem && err.code === 'no_configuration')
      return null;
    throw err;
  }
}

export const emptyForm = (principlesVersion: number): Form => ({
  systemPrompt: '',
  areas: [],
  principlesVersion,
});

/** What the page starts from once `saved` is read; `typed` is kept on top of it, instead of a stored draft. */
export function startOf(
  at: number,
  saved: CurrentConfig | null,
  notice: Happened | null,
  typed: Form | undefined,
  principlesVersion: number,
): Start {
  const stored = (notice?.kind !== 'saved' && saved?.latestDraft) || null;
  const config = stored ?? saved;
  return {
    at,
    saved,
    form: typed ?? (config ? formOf(config) : emptyForm(principlesVersion)),
    draft: stored && draftOf(saved),
    notice,
  };
}

/** Keeps `onStand` told of what the page stands on; null once the page is left. */
export function useStandpoint(
  onStand: (now: Standpoint | null) => void,
  client: ApiUser,
  saved: { id: string } | null,
  draft: StoredDraft | null,
  /** The page differs from the version in use. */
  unsaved: boolean,
  setStatus: Dispatch<SetStateAction<Status>>,
  status: Status,
) {
  const version = saved?.id;
  // Words on their way to being the next version aren't taken away by it.
  const isTyped = unsaved && status.kind !== 'busy';
  useEffect(() => {
    onStand({
      client,
      version,
      draft,
      isTyped,
      askToReload: () => setStatus({ kind: 'stale' }),
    });
    return () => onStand(null);
  }, [onStand, client, version, draft, isTyped, setStatus]);
}
