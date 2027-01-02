'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ApiUser } from '@/lib/api-user';
import {
  DraftKeeper,
  type Newer,
  type Standing,
  type StoredDraft,
} from './draft-keeper';

/** How long after the last change the draft is stored. */
const PAUSE_MS = 3_000;

/**
 * Keeps an Admin's unsaved changes at api-admin as their draft (REQ-AIC-077): stored a moment after
 * the last change, and at once when the page is hidden or left. Words api-admin would refuse wait
 * until they are put right.
 */
export function useStoredDraft(
  client: ApiUser,
  /** The draft api-admin gives back now. */
  start: StoredDraft | null,
  /** The id of the version the page shows as the one in use. */
  version: string | undefined,
  standing: Standing,
  newer: Newer,
) {
  const { form, words, live, off } = standing;
  const [keeper] = useState(
    () => new DraftKeeper(client, start, version, standing, newer),
  );
  const { draft, saving, unsure, failed } = useSyncExternalStore(
    keeper.subscribe,
    keeper.get,
    keeper.get,
  );
  useEffect(() => keeper.update(standing, newer));

  const pause = words === live ? 0 : PAUSE_MS;
  useEffect(() => {
    if (off) return;
    const timer = setTimeout(() => void keeper.store(), pause);
    return () => clearTimeout(timer);
  }, [words, off, pause, keeper]);

  useEffect(() => {
    const hidden = () => {
      if (document.hidden) keeper.storeNow(false);
    };
    const away = () => keeper.storeNow(true);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', away);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', away);
      // A link went to another page of the site.
      keeper.storeNow(false);
    };
  }, [keeper]);

  const problem = failed?.words === words ? failed.message : null;
  return {
    draft,
    /** Opening the page again gives these exact words. */
    isStored:
      live !== null && !unsure && !problem && (draft?.words ?? live) === words,
    saving,
    problem,
    store: keeper.store,
    storeNow: keeper.storeNow,
    discard: keeper.discard,
    idOf: () => keeper.idOf(form, words),
  };
}

/**
 * While `unstored`, the browser asks before the page is closed or reloaded; what can be stored is
 * sent meanwhile.
 */
export function useUnloadWarning(
  unstored: boolean,
  storeNow: (gone: boolean) => void,
) {
  useEffect(() => {
    if (!unstored) return;
    const unload = (e: BeforeUnloadEvent) => {
      // The Admin may stay.
      storeNow(false);
      e.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [unstored, storeNow]);
}
