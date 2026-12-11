import type { MutableRefObject } from 'react';
import type { Stored } from './draft-storage';

/**
 * Which draft a piece of async work started for (Codex #438 round 3). Every answer the draft
 * code waits for (a create, a save, the check after a `412` and its read, a load, Reload, a
 * submission) takes one when it starts, and `isCurrent` is asked before it writes anything the
 * page shows: the draft's state, its save status, an error, the address. An answer for a draft
 * no longer open may only update that draft's own copy on this device.
 */
export interface DraftToken {
  /** The draft hook's generation: it steps on when another draft or a new story is put on the page. */
  readonly gen: number;
  /** The draft's id; none yet for a new story, until its create answers (`created`). */
  id: string | null;
}

/** What says which draft is open: the hook's refs. */
export interface OpenDraft {
  state: MutableRefObject<Stored>;
  generation: MutableRefObject<number>;
  /** False once the flow is gone (left, or another person signed in). */
  alive: MutableRefObject<boolean>;
}

/** The draft open now, for work starting now. */
export const tokenOf = (open: OpenDraft): DraftToken => ({
  gen: open.generation.current,
  id: open.state.current.draftId,
});

/**
 * True while the draft `token` was taken for is still the one open, and the flow is still here.
 * A new story's create giving it its id keeps it the same draft (the generation doesn't step).
 */
export const isCurrent = (open: OpenDraft, token: DraftToken): boolean =>
  open.alive.current &&
  open.generation.current === token.gen &&
  (token.id === null || open.state.current.draftId === token.id);
