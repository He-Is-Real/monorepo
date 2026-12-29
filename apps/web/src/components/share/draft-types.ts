import type { KeptChanges } from './draft-kept';
import type { SavesByItself } from './draft-online';
import type { SubmitAttempt } from './draft-storage';
import type { DraftToken } from './draft-token';
import type { UnsentNotice } from './draft-unsent';
import type { SocialMediaSharing, StoryFields, StoryFormat } from './share-api';

/** What the draft hook (use-draft.ts) shows and offers the share flow. */

export type SaveStatus =
  | 'idle' // nothing typed yet
  | 'unsaved' // kept on this device; no draft on the server yet (needs a title and text)
  | 'saving'
  | 'saved'
  | 'offline' // api-user couldn't be reached, or its answer couldn't be read; kept on this device
  | 'conflict' // the story changed elsewhere: the save was refused; the person reloads
  | 'error' // refused (e.g. the weekly limit); `error` says why
  | 'submitted'; // it has been submitted meanwhile (e.g. a submission whose answer was lost)

/** What a write refused as changed elsewhere (`412`) found when the story was read again. */
export type StaleOutcome =
  /** Only something else moved the version on: adopted; the write may go again, once. */
  | 'same'
  /** Its words, themes or picture changed elsewhere: the page asks to reload. */
  | 'changed'
  /** Submitted meanwhile: nothing left to save here. */
  | 'submitted'
  /** The read failed: still asked to reload (Reload reads it again). */
  | 'unreadable'
  /**
   * Another draft or a new story was put on the page while it was read: nothing on the page
   * changed (that draft's copy on this device is checked again when it is carried on).
   */
  | 'overtaken';

export interface Draft extends SavesByItself {
  draftId: string | null;
  /** Shown again while a send of this draft by a page's resend ends: no edits (draft-catch-up.ts). */
  catchingUp: boolean;
  /** The draft's id, or the one its create made (null: not created yet; draft-known.ts). */
  openAs: string | null;
  /**
   * Steps on when another draft or a new story is put on the page (not when it is asked for), never
   * when this draft's first save gives it its id: work waiting on a draft can tell the two apart
   * (Codex #212 round 2), and a save started before then stays with its draft (Codex #438 round 2).
   */
  generation: number;
  version: number | null;
  /** Written, video or audio: chosen at the start, or the loaded draft's. */
  format: StoryFormat;
  /**
   * A new story (Choose's start, in its format; or a visit to the page that carries on no draft).
   * A story not created yet keeps what was typed; a draft already on the server is saved and
   * left as it is, to carry on from "Your drafts", and a new, empty story starts. False (nothing
   * changed) when another draft or new story was asked for while that save was under way.
   */
  startNew: (format?: StoryFormat) => Promise<boolean>;
  /** A draft `startNew` put away whose last changes still haven't reached us (REQ-SHR-170). */
  unsent: UnsentNotice;
  fields: StoryFields;
  status: SaveStatus;
  /**
   * The loaded story went for review before (sent back for changes, or taken down with Edit):
   * sending it again doesn't count against the weekly limit.
   */
  submittedBefore: boolean;
  error: string | null;
  /**
   * The reference of the save that failed on our side (no answer, or "try again later"): the
   * call's, or a fresh one; for the reference line under the message. Null otherwise.
   */
  errorReference: string | null;
  /** The last save got no answer at all ("We couldn't reach He Is Real…"). */
  noAnswer: boolean;
  /**
   * Counts the saves refused because a chosen theme no longer exists (themes plan v3): the
   * choice is cleared and the flow reads the themes again.
   */
  themesChanged: number;
  /**
   * A save was refused until the person agrees (plan 4e: `testimony_consent_required` or
   * `terms_agreement_required`); the flow asks, and the draft stays on this device meanwhile.
   */
  agreementNeeded: 'testimony-consent' | 'terms-of-use' | null;
  update: (change: Partial<StoryFields>) => void;
  /** Saves now; true when the server has everything on screen. */
  flush: () => Promise<boolean>;
  /**
   * Loads a draft from the server (resuming after a reload, or "Continue"). Answers whether it
   * can still be edited: `false` when it has been submitted meanwhile (e.g. a submission whose
   * answer was lost went through), and then nothing is kept for it; `null`, changing nothing,
   * when another draft or a new story was asked for while it was read. With `follow`,
   * a later read of the same draft answers for this one (draft-last-read.ts).
   */
  load: (id: string, follow?: boolean) => Promise<boolean | null>;
  /**
   * After a conflict: reads the story again and puts the server's version on the page; this
   * page's unsaved title and text go to `kept` (REQ-SAV-006). If it can't be read, the conflict
   * stays and `error` says why.
   */
  reload: () => Promise<void>;
  /** "Your unsaved changes": words kept by Reload, until discarded or the story is sent. */
  kept: KeptChanges;
  /** Steps on each Reload, so what the page read of the story elsewhere (its picture) is read again. */
  reloads: number;
  /**
   * True from the moment a save is refused as changed elsewhere until Reload: nothing may be
   * written to the story meanwhile (autosave, or a panel's own change such as removing a picture).
   */
  conflicted: () => boolean;
  /**
   * Another write to the story (an upload request, removing a picture) was refused as changed
   * elsewhere (412): the same as a refused save. Nothing more is written until Reload.
   */
  changedElsewhere: () => void;
  /**
   * The one check every write of the story makes after a `412` (REQ-SAV-001, KC-24): it stops
   * every save, reads the story once, and answers `same` (version adopted, saving resumes; the
   * caller may send its write again, once) or otherwise leaves the page asking to reload.
   */
  whenStale: () => Promise<StaleOutcome>;
  /** The picture this page put on or took off, or read as the story's (its path; null: none). */
  knowPicture: (path: string | null) => void;
  /** After submitting draft `draftId`: forget its copy on this device (any draft, open or not). */
  forget: (draftId: string) => void;
  /** The story's new version after a command (submit) moved it. */
  setVersion: (version: number) => void;
  /** The draft's id and version now (after a save), not as of the last render. */
  current: () => { draftId: string | null; version: number | null };
  /** A video or audio story without a title, now (after a load), not as of the last render. */
  needsTitle: () => boolean;
  /**
   * The draft open now, for async work starting now (draft-token.ts): after each await, the work
   * asks `isCurrent` before it changes anything the page shows.
   */
  token: () => DraftToken;
  /** True while the draft `token` was taken for is still open (and the flow still here). */
  isCurrent: (token: DraftToken) => boolean;
  /**
   * The submission to send for this draft at `version`: the unresolved one when there is
   * one for that version, else a new one, kept (in this tab's storage, per person and draft)
   * until it's settled. So a lost answer, then Back and Review again, or a reload, sends the
   * same key and the API replays what happened (Codex #118).
   */
  beginSubmit: (
    draftId: string,
    version: number,
    share?: SocialMediaSharing,
  ) => SubmitAttempt;
  /** The unresolved submission kept for this draft at `version`, if any (its body is fixed). */
  keptSubmit: (draftId: string, version: number) => SubmitAttempt | null;
  /** Forget the submission: it succeeded, or was definitely refused. Keep it when unknown. */
  settleSubmit: (draftId: string) => void;
}
