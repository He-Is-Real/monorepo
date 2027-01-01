import { staffProblem } from '@/components/admin/staff-problem';
import { ourSideProblem } from '@/components/errors/problem';
import type { StatusTone } from '@heisreal/web-ui';
import type {
  AiCheckState,
  StoryAiCheck,
} from '@/components/ai-check/ai-check-api';
import type { ReactNode } from 'react';
import {
  sanitizeStoryFilters,
  type StoryFilters,
  type StoryFormat,
} from '@heisreal/story-filters';
import {
  type Agreement,
  ApiUserProblem,
  NotSignedIn,
  StaleVersion,
} from '@/lib/api-user';
import type {
  MediaPlayback,
  PublicStory,
  StoryImage,
} from '@/lib/public-stories';
import { timeByServer } from '@/lib/server-clock';

/**
 * The moderators' list's states (Joel 2026-11-14): every story that isn't public, one at a
 * time; `processing` is waiting too, but can't be approved yet; `draft` (never sent) is for Admins only;
 * `all` is the others together. The list opens on `pending`.
 */
export const LIST_STATES = [
  { state: 'pending', label: 'Waiting for review', admin: false },
  { state: 'processing', label: 'Processing / cooldown', admin: false },
  { state: 'editing', label: 'Being edited', admin: false },
  { state: 'hidden', label: 'Taken down', admin: false },
  { state: 'rejected', label: 'Rejected', admin: false },
  { state: 'draft', label: 'Drafts never sent', admin: true },
  { state: 'all', label: 'All', admin: false },
] as const;
export type ListState = (typeof LIST_STATES)[number]['state'];
/** One story's own state. */
export type RowState = Exclude<ListState, 'all'>;

export const isListState = (s: string | undefined): s is ListState =>
  LIST_STATES.some((l) => l.state === s);

/** api-admin's `ModerationListItem`: one row of the list. */
export interface ListItem {
  id: string;
  state: RowState;
  /** What put it in this state (its current status entry); null for a draft. */
  action: string | null;
  title: string;
  primaryFormat: StoryFormat;
  themes: { id: string; name: string }[];
  /** When it entered this state (a draft: when it was started); the list's order. */
  since: string;
  sentAt: string | null;
  updatedAt: string;
  /**
   * Part 1a: `ours` when it waits for review or the site took it off, and its file's check keeps
   * giving up on our side (after the nightly retries): "A problem on our side". TC22 B:
   * `transcript_unavailable` when it waits for review and its file's transcript couldn't be made.
   */
  mediaProblem?: 'ours' | 'transcript_unavailable' | null;
  /** On a `processing` story: why it can't be approved yet. */
  approvalWait: ApprovalWait | null;
  /**
   * Its AI check: the main rating, or why there is none. Missing from an api-admin older than this
   * page (during a deploy).
   */
  aiCheck?: { state: AiCheckState; main: number | null };
}

/** api-admin's `ApprovalWait`: why a story can't be approved yet, and from when, if that is known. */
export interface ApprovalWait {
  code:
    | 'media_recently_uploaded'
    | 'media_not_ready'
    | 'media_still_processing'
    | 'transcript_not_ready';
  availableAt: string | null;
}

/**
 * api-admin's `ModerationListCounts`: each state's stories whatever the filters (drafts
 * only for an Admin), and this state's by format with the search and theme but not the format.
 */
export interface ListCounts {
  states: Partial<Record<ListState, number>>;
  formats: Record<StoryFormat, number>;
}

export interface ListPage {
  data: ListItem[];
  nextCursor: string | null;
  counts: ListCounts;
}

/** The list's orders; `oldest` (the old queue's) is the default. */
export const SORTS = [
  { sort: 'oldest', label: 'Oldest first' },
  { sort: 'newest', label: 'Newest first' },
  { sort: 'changed', label: 'Recently changed' },
  // Only for the stories waiting for review: `sortsFor`.
  { sort: 'rating', label: 'Lowest rating first' },
] as const;
export type Sort = (typeof SORTS)[number]['sort'];

/** The orders a state offers: lowest rating first only where a rating is waited for. */
export const sortsFor = (state: ListState) =>
  SORTS.filter((s) => s.sort !== 'rating' || state === 'pending');

/** These filters on another state, in the default order if it doesn't offer theirs. */
export const inState = (f: ListFilters, state: ListState): ListFilters => ({
  ...f,
  state,
  sort: sortsFor(state).some((s) => s.sort === f.sort) ? f.sort : 'oldest',
});

/**
 * What the list shows: every filter and the sort live in the address. The theme and
 * format are browse's own filter (libs/story-filters, Joel 2026-11-19): one format,
 * and themes stacked, a story carrying every one (Joel 2026-11-21).
 */
export interface ListFilters extends StoryFilters {
  state: ListState;
  q: string | null;
  sort: Sort;
}

/** api-admin's limit on the search: a longer one would be a 400. */
const MAX_SEARCH = 100;

const all = (v: string | string[] | undefined) =>
  v === undefined ? [] : typeof v === 'string' ? [v] : v;

/**
 * The list's filters from its address, keeping only what api-admin takes (anything else is left
 * out, as an unknown state opens on the default). Whether drafts are allowed is the caller's.
 */
export function listFilters(
  sp: Record<string, string | string[] | undefined>,
): ListFilters {
  const [state] = all(sp['state']);
  const [sort] = all(sp['sort']);
  const q = all(sp['q'])[0]?.trim() ?? '';
  const filters: ListFilters = {
    state: 'pending',
    q: q === '' ? null : [...q].slice(0, MAX_SEARCH).join(''),
    // As browse reads its address: an unknown or repeated one is left out (themes stack).
    ...sanitizeStoryFilters({ theme: sp['theme'], format: sp['format'] }),
    sort: SORTS.some((s) => s.sort === sort) ? (sort as Sort) : 'oldest',
  };
  return inState(filters, isListState(state) ? state : 'pending');
}

/** The filters as query parameters, defaults left out (the page's address and api-admin's). */
export function listQuery(f: ListFilters): URLSearchParams {
  const sp = new URLSearchParams();
  if (f.state !== 'pending') sp.set('state', f.state);
  if (f.q) sp.set('q', f.q);
  if (f.format) sp.set('format', f.format);
  for (const id of f.themes) sp.append('theme', id);
  if (f.sort !== 'oldest') sp.set('sort', f.sort);
  return sp;
}

/** The list's address for these filters. */
export function moderationHref(f: ListFilters): string {
  const sp = listQuery(f);
  return sp.size ? `/moderation?${sp}` : '/moderation';
}

/** How many filters are on (the phone's "Filters and sort (N)"): the sort isn't one. */
export const activeFilters = (f: ListFilters) =>
  (f.q ? 1 : 0) + (f.format ? 1 : 0) + f.themes.length;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long a story has been in its state: "14 min", "2 h 14 min", "3 days". */
export function waitingFor(since: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(since));
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`;
  if (ms < DAY) {
    const h = Math.floor(ms / HOUR);
    const min = Math.floor((ms % HOUR) / MINUTE);
    return min ? `${h} h ${min} min` : `${h} h`;
  }
  const days = Math.floor(ms / DAY);
  return days === 1 ? '1 day' : `${days} days`;
}

/**
 * Joel, 2026-11-17: only a story waiting for review (`state`: its own, on All too) over 2 days is `late`
 * (orange), over 7 days `overdue` (red).
 */
export function waitingAlert(
  state: RowState,
  since: string,
  now: number,
): 'late' | 'overdue' | null {
  if (state !== 'pending') return null;
  const ms = now - Date.parse(since);
  return ms > 7 * DAY ? 'overdue' : ms > 2 * DAY ? 'late' : null;
}

/** What a row (and the review page) says the story is, from its state and what put it there. */
export function stateLabel(state: string, action: string | null): string {
  switch (state) {
    case 'pending':
      return 'Waiting for review';
    case 'processing':
      return 'Processing / cooldown';
    case 'approved':
      return 'Published';
    case 'rejected':
      return 'Rejected';
    case 'draft':
      return 'Draft, never sent';
    case 'hidden':
      return action === 'hiddenByModerator'
        ? 'Taken down by a moderator'
        : 'Hidden by the site while its video or audio can’t play';
    case 'editing':
      return action === 'changesRequested'
        ? 'Sent back by a moderator'
        : action === 'fileUnusable'
          ? 'Sent back automatically: its file can’t be used'
          : 'Being edited by the person';
  }
  return state;
}

/** A state's badge colour, by meaning (Joel, 20 November 2026), as on My submissions. */
export function stateTone(state: string, action: string | null): StatusTone {
  switch (state) {
    case 'pending':
      return 'brand';
    case 'approved':
      return 'success';
    case 'rejected':
      return 'danger';
    case 'hidden':
      return 'warning';
    case 'editing':
      return action === 'changesRequested' || action === 'fileUnusable'
        ? 'brand'
        : 'neutral';
  }
  return 'neutral';
}

/** api-admin's `ModerationStatusEntry`. */
export interface StatusEntry {
  /** What happened (the step); `status` is where it left the story. */
  action: string;
  status: string;
  actor: 'person' | 'moderator' | 'system';
  comment: string | null;
  /** On a `fileUnusable` entry: why the file couldn't be used; null on every other entry. */
  unusableReason: 'unreadable' | 'too_big' | 'too_long' | null;
  /** On a moderator's entry: the Moderator's or Admin's email; else null. */
  staffEmail: string | null;
  at: string;
}

/** api-admin's `StoryModeration` (M3 task 3.2; M3 plan PR 6). */
export interface ModerationStory {
  id: string;
  version: number;
  /**
   * Waiting for review, published, hidden or rejected: something to decide. Being
   * edited (a draft when `submittedAt` is null, Admins only): read only.
   */
  status: 'editing' | 'pending' | 'approved' | 'hidden' | 'rejected';
  title: string;
  body: string | null;
  bylineName: string | null;
  primaryFormat: 'video' | 'audio' | 'written';
  /** As the public's, plus how far Bunny has got with it. */
  media: (MediaPlayback & {
    processing: 'processing' | 'ready' | 'failed' | null;
  })[];
  image: StoryImage | null;
  /** The file's transcript once it has one and can be played; else null (REQ-TRN-024). */
  transcript: PublicStory['transcript'];
  themes: { id: string; name: string }[];
  /** When it was last sent; null for a draft never sent. */
  submittedAt: string | null;
  /**
   * Why it can't be approved yet, as its row in the list says; null unless the list has it under
   * `processing`. Missing from an api-admin older than this page (during a deploy).
   */
  approvalWait?: ApprovalWait | null;
  /** The IP address it was last sent from: Admins only, for 30 days (block list); else null. */
  senderIp: string | null;
  /** Whether `senderIp` is on the block list; null when `senderIp` is. */
  senderIpBlocked: boolean | null;
  /** The email it was last sent with: Admins only, kept as long as the story. */
  senderEmail: string | null;
  /** Whether `senderEmail` is on the block list; null when `senderEmail` is. */
  senderEmailBlocked: boolean | null;
  /**
   * The social media sharing consent its owner ticked for it, or null. Admins only: always null
   * for a Moderator. Missing from an api-admin older than this page (during a deploy).
   */
  socialMediaSharingConsent?: Agreement | null;
  /** Its AI check. Missing from an api-admin older than this page (during a deploy). */
  aiCheck?: StoryAiCheck;
  /** What a decision names in `If-Match`. */
  reviewTag: string;
  statusLog: StatusEntry[];
}

/** The decisions, by api-admin's route, and the status entry each adds. */
export type DecisionRoute =
  | 'approve'
  | 'request-changes'
  | 'reject'
  | 'hide'
  | 'show'
  | 'return-to-queue';

/** What the moderator did, as the page confirms it (and an Admin's Delete). */
export const DONE: Record<DecisionRoute | 'delete', string> = {
  approve: 'Approved. It’s on the site now.',
  'request-changes': 'Sent back. The person can read your note.',
  reject: 'Rejected. The person can read your note.',
  hide: 'Taken down. It stays off the site until a moderator shows it again.',
  show: 'Shown again. It’s back on the site.',
  'return-to-queue':
    'Put back in the waiting list. Any moderator can decide it again.',
  delete: 'Deleted. The story and its files are gone.',
};

/** The system's own line for a file it sent a story back for, in the history and the notice. */
export function sentBackWords(
  reason: StatusEntry['unusableReason'],
  format: ModerationStory['primaryFormat'],
): string {
  const what = format === 'audio' ? 'recording' : 'video';
  switch (reason) {
    case 'too_big':
      return `Sent back automatically: the ${what} is bigger than we can take`;
    case 'too_long':
      return `Sent back automatically: the ${what} is longer than we can take`;
    default:
      return `Sent back automatically: the ${what} couldn’t be processed`;
  }
}

/**
 * What "Put back in the waiting list" did, read afresh: a story whose file can't be used goes
 * straight back to its owner (REQ-MOD-167). `after` is null when it couldn't be read: then only
 * the step itself is confirmed.
 */
export function putBackNotice(after: ModerationStory | null): {
  text: string;
  tone: 'done' | 'refreshed';
} {
  if (!after) return { text: 'Put back in the waiting list.', tone: 'done' };
  const newestFirst = [...after.statusLog].reverse();
  const put = newestFirst.find((e) => e.action === 'returnedToQueue');
  const back = newestFirst.find((e) => e.action === 'fileUnusable');
  return put && back && back.at >= put.at
    ? {
        text: `${sentBackWords(back.unusableReason, after.primaryFormat)}.`,
        tone: 'refreshed',
      }
    : { text: DONE['return-to-queue'], tone: 'done' };
}

/** What failed, in the review page's words, when a decision or an Admin's Delete didn't go through. */
export const NOT_DONE: Record<DecisionRoute | 'delete', string> = {
  approve: 'The story couldn’t be approved.',
  'request-changes': 'The story couldn’t be sent back.',
  reject: 'The story couldn’t be rejected.',
  hide: 'The story couldn’t be taken down.',
  show: 'The story couldn’t be shown again.',
  'return-to-queue': 'The story couldn’t be put back in the waiting list.',
  delete: 'The story couldn’t be deleted.',
};

const timeOnly = new Intl.DateTimeFormat('en-GB', {
  timeStyle: 'short',
  timeZone: 'Europe/London',
});
const ukDay = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'short',
  timeZone: 'Europe/London',
});
/**
 * "14:05" today, else "13 November 2026 at 14:05" (UK time). Rounded up to the next whole minute,
 * so it never names a time before the database's deadline (14:05:59 reads "from 14:06").
 */
function fromTime(iso: string, now = new Date(timeByServer())): string {
  const at = new Date(Math.ceil(Date.parse(iso) / 60_000) * 60_000);
  return ukDay.format(at) === ukDay.format(now)
    ? timeOnly.format(at)
    : sentAt(at.toISOString());
}

/** Which file a media refusal is about, as moderators read it. */
const fileOf = (story: Pick<ModerationStory, 'primaryFormat'>) =>
  story.primaryFormat === 'video'
    ? 'video'
    : story.primaryFormat === 'audio'
      ? 'audio file'
      : 'picture';

/** Whether the story waits for its files to be processed (not for a time, or its transcript). */
export const waitsForFile = (wait: ApprovalWait) =>
  !wait.availableAt && wait.code !== 'transcript_not_ready';

/**
 * What a story on "Processing / cooldown" waits for: as its `line` in the list says it, and as the
 * review page's `sentence`.
 */
export function waitWords(
  story: Pick<ListItem, 'primaryFormat'>,
  wait: ApprovalWait,
): { line: string; sentence: string } {
  if (wait.availableAt) {
    const from = `be approved from ${fromTime(wait.availableAt)}`;
    return { line: `Can ${from}`, sentence: `It can ${from}.` };
  }
  const [what, doing] = waitsForFile(wait)
    ? [fileOf(story), 'being processed']
    : ['transcript', 'being made'];
  return {
    line: `${what[0].toUpperCase()}${what.slice(1)} ${doing}`,
    sentence: `Its ${what} is ${doing}.`,
  };
}

/**
 * Why a decision didn't go through, and what the page does next: `refresh` when the story moved on (the first decision wins), `anyway` when
 * an Admin may approve anyway (only while the media is still being processed or has no
 * transcript).
 */
export interface Refusal {
  message: ReactNode;
  refresh?: boolean;
  anyway?: boolean;
  /** Shown to Admins with Approve anyway / Show anyway: what going anyway means. */
  anywayNote?: string;
}

/** `what` as {@link moderationProblem}'s: `null` on a public page. */
export function decisionRefusal(
  err: unknown,
  story: Pick<ModerationStory, 'primaryFormat'>,
  route: DecisionRoute | 'delete',
  what: string | null,
): Refusal {
  const file = fileOf(story);
  const verb = route === 'show' ? 'show it again' : 'approve it';
  if (err instanceof StaleVersion) {
    return {
      message:
        'This story changed since you opened it. Here it is as it is now.',
      refresh: true,
    };
  }
  if (err instanceof ApiUserProblem) {
    const refusal = problemRefusal(err, file, verb);
    if (refusal) return refusal;
  }
  // A role taken away meanwhile says what wasn't done, not whom the page is for.
  return {
    message:
      what === null ? moderationProblem(err, what) : staffProblem(err, what),
  };
}

/** Why the story can't be approved yet, or only by an Admin; null when no wait refused it. */
function waitRefusal(
  err: ApiUserProblem,
  what: string,
  verb: string,
): Refusal | null {
  const p = err.problem as { code?: string; availableAt?: string };
  switch (p.code) {
    case 'media_recently_uploaded':
      // MA4 D (Joel, 2026-12-29): an Admin may go anyway while the upload link is live.
      return {
        message: p.availableAt
          ? `The ${what} is still being processed. You can ${verb} from ${fromTime(p.availableAt)}.`
          : `The ${what} is still being processed. Try again in a few minutes.`,
        anyway: true,
        ...(p.availableAt && {
          anywayNote: `The ${what} could still be replaced until ${fromTime(p.availableAt)}.`,
        }),
      };
    case 'media_still_processing':
      return {
        message: `The ${what} is still being processed. Try again in a few minutes.`,
        anyway: true,
      };
    case 'transcript_not_ready':
      return {
        message:
          'The transcript is still being made. Try again in a few minutes.',
        anyway: true,
      };
    case 'transcript_unavailable':
      return {
        message: `The transcript couldn’t be made, so only an Admin can ${verb}.`,
        anyway: true,
      };
    case 'media_not_ready':
      return {
        message: `The ${what} hasn’t finished processing, so you can’t ${verb} yet.`,
      };
  }
  return null;
}

/** api-admin's refusal codes (and a story gone), in words; null for any other problem. */
function problemRefusal(
  err: ApiUserProblem,
  what: string,
  verb: string,
): Refusal | null {
  switch ((err.problem as { code?: string }).code) {
    case 'already_decided':
      return {
        message: 'Another moderator has already decided this story.',
        refresh: true,
      };
    case 'wrong_status':
      return {
        message:
          'This story changed since you opened it. Here it is as it is now.',
        refresh: true,
      };
    case 'picture_changed_at_bunny':
      // Joel, 2026-11-17: approve anyway can't fix it; sending it back can.
      return {
        message:
          'The picture changed at Bunny. Send it back so the person sends again.',
      };
    case 'testimony_consent_required':
      return {
        message:
          'This story can’t go on the site: the person hasn’t agreed to the testimony consent.',
      };
    case 'validation_failed':
      return {
        message: err.problem.errors?.[0]?.message ?? 'Check your note.',
      };
  }
  const wait = waitRefusal(err, what, verb);
  if (wait) return wait;
  if (err.status === 404) {
    return {
      message: 'This story is no longer here. It may have been deleted.',
      refresh: true,
    };
  }
  return null;
}

/**
 * What to tell a moderator when api-admin refused or couldn't answer. On the staff pages `what`
 * failed, in the page's words, and `staffProblem` adds why. `null` on a public page (a story's
 * "Take down"): only "try again later", staff included. Each with its reference line.
 */
export function moderationProblem(
  err: unknown,
  what: string | null,
): ReactNode {
  if (err instanceof NotSignedIn) return 'You’re signed out. Sign in again.';
  if (err instanceof ApiUserProblem && err.status === 403)
    return 'This page is for moderators.';
  return what === null ? ourSideProblem(err) : staffProblem(err, what);
}

const when = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'Europe/London',
});
/** A time as moderators read it, in UK time: "9 November 2026 at 14:05". */
export const sentAt = (iso: string) => when.format(new Date(iso));

const shortDay = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Europe/London',
});
/** A time in the list's columns, in UK time: "9 Nov 2026, 14:05". */
export const listTime = (iso: string) => {
  const d = new Date(iso);
  return `${shortDay.format(d)}, ${timeOnly.format(d)}`;
};

/** What each format is called: the shared filter's names (libs/story-filters). */
export { FORMAT_LABELS as FORMAT_LABEL } from '@heisreal/story-filters';
