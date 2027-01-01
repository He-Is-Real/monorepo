import type { ReactNode } from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import { ask, type CurrentConfig, paths, read } from './admin-api';
import { checkForm, type Form, formOf, toSave, wordsOf } from './config-model';

/** A draft api-admin has stored, and its words: while the page's are the same, it is that draft. */
export interface StoredDraft {
  id: string;
  words: string;
}

/** The draft `config` comes with, if it has one. */
export function draftOf(config: CurrentConfig | null): StoredDraft | null {
  const draft = config?.latestDraft;
  return draft ? { id: draft.id, words: wordsOf(formOf(draft)) } : null;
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

/** What clearing the draft found: a version newer than the page's. */
export interface Newer {
  /** Nothing was typed meanwhile: show `config`, whose draft is now `draft`. */
  onNewer: (config: CurrentConfig, draft: StoredDraft | null) => void;
  /** Something was: the Admin asks for the newer version, and keeps it. */
  onBehind: () => void;
}

/** What the page shows of it. */
interface Shown {
  /** The newest draft api-admin is known to have. */
  draft: StoredDraft | null;
  saving: boolean;
  /** Two saves were on their way at once: which one api-admin has as the newest isn't known. */
  unsure: boolean;
  /** Why these words weren't stored. */
  failed: { words: string; message: ReactNode } | null;
}

/** A save on its way. */
interface Sent {
  words: string;
  /** It goes on without the page. A browser may finish even one the page calls back. */
  outlives: boolean;
  stop: AbortController;
}

/** The newest save, of this page or the one just left: they go one at a time, in order. */
let last: Promise<unknown> = Promise.resolve();

/** Once no draft is on its way: the configuration read after it has the newest one. */
export const draftsSettled = (): Promise<unknown> => last;

const isInvalid = (err: unknown) =>
  err instanceof ApiUserProblem && err.code === 'validation_failed';

/** Runs `what` after the save before it. */
function inTurn<T>(what: () => Promise<T>): Promise<T> {
  const mine = last.then(what);
  last = mine.catch(() => undefined);
  return mine;
}

/**
 * Keeps one page's words at api-admin as the Admin's draft. api-admin gives back the newest draft, so
 * a draft is cleared by storing the version in use's words after it: opening on them is opening with
 * no draft. Saves go one at a time, except as the page is hidden or left: it may never run again, so
 * the newest words go at once, beside what is on its way. Either may then arrive last, so once both
 * are answered the newest are sent again, which stores nothing when they are the newest draft already.
 */
export class DraftKeeper {
  private shown: Shown;
  private readonly listeners = new Set<() => void>();
  /** Oldest first. */
  private readonly onWay = new Set<Sent>();
  /** Saves and clearings under way. */
  private running = 0;
  private sent = 0;
  /** Which save `shown.draft` is from. */
  private answered = 0;
  /** How many saves went beside another. */
  private beside = 0;
  /** The page shows a newer version instead: these words are gone. */
  private over = false;

  constructor(
    private readonly client: ApiUser,
    /** The draft api-admin gives back now. */
    draft: StoredDraft | null,
    /** The version the page shows as the one in use. */
    private readonly version: string | undefined,
    private now: Standing,
    private newer: Newer,
  ) {
    this.shown = { draft, saving: false, unsure: false, failed: null };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly get = (): Shown => this.shown;

  update(now: Standing, newer: Newer) {
    this.now = now;
    this.newer = newer;
  }

  /** Stores the page's words as they are when their turn comes, if they need it. */
  readonly store = (): Promise<void> => inTurn(() => this.settle());

  /** Clears the draft, and finds out whether the page's version is still the one in use. */
  readonly discard = (): Promise<void> => {
    const { live } = this.now;
    return live === null
      ? Promise.resolve()
      : inTurn(() => this.attempt(live, () => this.clear()));
  };

  /** The id of the draft with these words, stored now if it isn't yet. */
  readonly idOf = (form: Form, words: string): Promise<string> =>
    inTurn(async () => {
      const { draft, unsure } = this.shown;
      if (draft?.words === words && !unsure) return draft.id;
      return this.post(form, words);
    });

  /**
   * Stores the newest words without waiting for anything, in a save that outlives the page. `gone`:
   * nothing of the page runs after this, so the saves that would end with it are called back.
   */
  readonly storeNow = (gone: boolean) => {
    const { form, words, live, off } = this.now;
    if (off || live === null || this.over) return;
    if (gone)
      for (const sent of this.onWay) if (!sent.outlives) sent.stop.abort();
    // Clearing looks first at what is in use, which a page that is left has no time for.
    const isClear = words === live && this.needs(words);
    if (this.running === 0 && !isClear)
      return void inTurn(() => this.settle(true));
    const newest = this.newestOnWay();
    if (newest?.words === words && (newest.outlives || !gone)) return;
    if (checkForm(form)) return;
    this.beside++;
    this.show({ unsure: true });
    const beside = this.attempt(words, () => this.post(form, words, true));
    last = Promise.all([last, beside]).then(() => this.settle());
  };

  private show(patch: Partial<Shown>) {
    this.shown = { ...this.shown, ...patch };
    for (const listener of this.listeners) listener();
  }

  private newestOnWay = () => [...this.onWay].at(-1);

  /** Whether api-admin may give back other words than these. */
  private needs(words: string): boolean {
    const { draft, unsure } = this.shown;
    return unsure || words !== (draft?.words ?? this.now.live);
  }

  private async settle(outlives = false): Promise<void> {
    const { form, words, live, off } = this.now;
    if (off || live === null || this.over) return;
    if (!this.needs(words) || this.newestOnWay()?.words === words) return;
    if (words === live) return this.attempt(words, () => this.clear());
    if (checkForm(form)) return;
    return this.attempt(words, () => this.post(form, words, outlives));
  }

  /** Does `what`; the page says why when these words still need it after. */
  private async attempt(
    words: string,
    what: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await what();
    } catch (err) {
      const isSaid = !isInvalid(err) && this.needs(words);
      this.show({
        failed: isSaid
          ? {
              words,
              message: staffProblem(
                err,
                'The configuration couldn’t be saved.',
              ),
            }
          : null,
      });
    }
  }

  private async during<T>(what: () => Promise<T>): Promise<T> {
    this.running++;
    this.show({ saving: true });
    try {
      return await what();
    } finally {
      this.running--;
      this.show({ saving: this.running > 0 });
    }
  }

  /** From now: whether nothing else was on its way until it is asked. */
  private sureAfter(): () => boolean {
    const { beside } = this;
    const alone = this.onWay.size === 0;
    return () => alone && beside === this.beside;
  }

  private post(form: Form, words: string, outlives = false): Promise<string> {
    const turn = ++this.sent;
    const isSure = this.sureAfter();
    const sent: Sent = { words, outlives, stop: new AbortController() };
    this.onWay.add(sent);
    return this.during(async () => {
      try {
        const { id } = await ask<{ id: string }>(
          this.client,
          paths.configs,
          { version: null, ...toSave(form) },
          { keepalive: outlives, signal: sent.stop.signal },
        );
        if (isSure()) this.show({ unsure: false });
        // A late answer to older words changes nothing.
        if (turn > this.answered) {
          this.answered = turn;
          this.show({ draft: { id, words }, failed: null });
        }
        return id;
      } finally {
        this.onWay.delete(sent);
      }
    });
  }

  /**
   * Against the version in use now: this page's may be an earlier one, and its words stored now would
   * be a draft of the newer.
   */
  private clear(): Promise<void> {
    const isSure = this.sureAfter();
    return this.during(async () => {
      const current = await read<CurrentConfig>(this.client, paths.current);
      const form = formOf(current);
      const words = wordsOf(form);
      const draft = draftOf(current);
      if (draft && draft.words !== words) await this.post(form, words);
      else {
        if (isSure()) this.show({ unsure: false });
        this.show({ draft, failed: null });
      }
      if (current.id === this.version || this.now.off) return;
      if (this.now.words !== this.now.live) return this.newer.onBehind();
      this.over = true;
      this.newer.onNewer(current, this.shown.draft);
    });
  }
}
