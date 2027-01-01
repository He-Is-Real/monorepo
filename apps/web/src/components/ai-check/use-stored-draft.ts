'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import { ask, paths } from './admin-api';
import { checkForm, type Form, toSave } from './config-model';

/** How long after the last change the draft is stored. */
const PAUSE_MS = 3_000;

/** A draft api-admin has stored, and its words: while the page's are the same, it is that draft. */
export interface StoredDraft {
  id: string;
  words: string;
}

/** The page's configuration, and what storing it depends on. */
export interface Standing {
  form: Form;
  words: string;
  /** The version in use's; null before the first is saved, when api-admin gives no draft back. */
  live: string | null;
  /** A version is being saved or was: its words need no draft. */
  off: boolean;
}

/** The newest save, of this page or the one just left: they go one at a time, in order. */
let last: Promise<unknown> = Promise.resolve();

/** Once no draft is on its way: the configuration read after it has the newest one. */
export const draftsSettled = (): Promise<unknown> => last;

const isInvalid = (err: unknown) =>
  err instanceof ApiUserProblem && err.code === 'validation_failed';

/**
 * Keeps an Admin's unsaved changes at api-admin as their draft (REQ-AIC-077): stored a moment after
 * the last change, and at once when the page is hidden or left. api-admin gives back the newest
 * draft, so putting the page back to the version in use stores those words, at once: opening on them
 * is opening with no draft. Words api-admin would refuse wait until they are put right.
 */
export function useStoredDraft(
  client: ApiUser,
  /** The draft api-admin gives back now. */
  start: StoredDraft | null,
  { form, words, live, off }: Standing,
) {
  const [draft, setDraft] = useState(start);
  const [saving, setSaving] = useState(false);
  /** Why these words weren't stored. */
  const [failed, setFailed] = useState<{
    words: string;
    message: ReactNode;
  } | null>(null);
  const kept = useRef(start);
  const now = useRef<Standing>({ form, words, live, off });
  useEffect(() => {
    now.current = { form, words, live, off };
  });

  /** Runs `what` after the save before it. */
  const inTurn = useCallback(<T>(what: () => Promise<T>): Promise<T> => {
    const mine = last.then(what);
    last = mine.catch(() => undefined);
    return mine;
  }, []);

  const post = useCallback(
    async (of: Form, its: string): Promise<StoredDraft> => {
      if (kept.current?.words === its) return kept.current;
      setSaving(true);
      try {
        const { id } = await ask<{ id: string }>(
          client,
          paths.configs,
          { version: null, ...toSave(of) },
          { keepalive: true },
        );
        const made = { id, words: its };
        kept.current = made;
        setDraft(made);
        setFailed(null);
        return made;
      } finally {
        setSaving(false);
      }
    },
    [client],
  );

  /** Stores the page's words as they are when their turn comes, if they need it. */
  const store = useCallback(
    () =>
      inTurn(async () => {
        const { form: of, words: its, live: inUse, off: stop } = now.current;
        if (stop || inUse === null) return;
        if (its === (kept.current?.words ?? inUse) || checkForm(of)) return;
        try {
          await post(of, its);
        } catch (err) {
          setFailed(
            isInvalid(err)
              ? null
              : {
                  words: its,
                  message: staffProblem(
                    err,
                    'The configuration couldn’t be saved.',
                  ),
                },
          );
        }
      }),
    [inTurn, post],
  );

  const pause = words === live ? 0 : PAUSE_MS;
  useEffect(() => {
    if (off) return;
    const timer = setTimeout(() => void store(), pause);
    return () => clearTimeout(timer);
  }, [words, off, pause, store]);

  useEffect(() => {
    const hidden = () => {
      if (document.hidden) void store();
    };
    const away = () => void store();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', away);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', away);
      // A link went to another page of the site.
      void store();
    };
  }, [store]);

  const isStored =
    live !== null && (draft ? draft.words === words : words === live);
  return {
    /** Opening the page again gives these exact words. */
    isStored,
    saving,
    problem: failed?.words === words ? failed.message : null,
    store,
    /** The id of the draft with these words, stored now if it isn't yet. */
    idOf: async () => (await inTurn(() => post(form, words))).id,
  };
}

/**
 * While `unstored`, the browser asks before the page is closed or reloaded; what can be stored is
 * sent meanwhile.
 */
export function useUnloadWarning(
  unstored: boolean,
  store: () => Promise<unknown>,
) {
  useEffect(() => {
    if (!unstored) return;
    const unload = (e: BeforeUnloadEvent) => {
      void store();
      e.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [unstored, store]);
}
