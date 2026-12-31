'use client';

import {
  ourSideProblem,
  plainProblem,
  restartingProblem,
} from '@/components/errors/problem';
import { ApiUserProblem, restartWait, StaleVersion } from '@/lib/api-user';
import { agreementFor } from '@/lib/agreements';
import type { AgreementName } from '@/lib/legal-text';
import type { Prepared } from './picture-file';
import { tooLarge } from './picture-file';
import {
  keepPictureName,
  pictureName,
  type PictureStateOf,
  type Shown,
  shownOf,
} from './picture-state';
import type { ShareApi, StoryFormat, UploadTarget } from './share-api';
import {
  AGREE_ASKS,
  agreeFirstMessage,
  forgetAttempt,
  outcomeUnknown,
  type useUploadRequest,
} from './upload-request';
import type { StaleOutcome } from './use-draft';

/**
 * The picture panel's writes (image-panel.tsx): adding a picture (RequestUpload, then the PUT of
 * its WebP to Bunny's storage with the presigned link), showing the story's picture when another
 * tab changed it, and removing it (EditStory). Every answer is used only by the run that asked,
 * for the draft it asked about: after sign-out, another person, or another draft, nothing is kept
 * or shown (Codex #140).
 */

/** What the writes work with: the panel's state, the draft, and the upload request. */
export interface PictureWrites {
  s: PictureStateOf;
  calls: ShareApi;
  owner: string;
  format: StoryFormat;
  /** `picture` or `thumbnail`. */
  noun: string;
  /** Saves the draft (creating it when it can be) and answers its id and version, or a reason. */
  prepareDraft: () => Promise<{ draftId: string; version: number } | string>;
  request: ReturnType<typeof useUploadRequest>;
  current: () => { draftId: string | null; version: number | null };
  setVersion: (version: number) => void;
  knowPicture: (path: string | null) => void;
  whenStale: () => Promise<StaleOutcome>;
  changedElsewhere: () => void;
  conflicted: () => boolean;
  /** Starts a run and answers its `gone()` (upload-request.ts `useRuns`). */
  begin: () => () => boolean;
  agreeAgain: (which: AgreementName) => Promise<boolean>;
}

/** Back to the picture with "Try again", and why it wasn't added. */
function back(
  s: PictureStateOf,
  picture: Prepared,
  onDraft: boolean,
  reason: React.ReactNode,
) {
  s.setPhase({ at: 'preview', picture, granted: onDraft });
  s.setProblem(reason);
}

/** The story's picture at the server now (and its version, kept if it moved on). */
async function read(w: PictureWrites, id: string): Promise<Shown | null> {
  const story = await w.calls.story(id);
  const { version } = w.current();
  if (w.current().draftId === id && (!version || story.version > version)) {
    w.setVersion(story.version);
  }
  return shownOf(story.image, (path) => pictureName(w.owner, id, path));
}

/** The picture's WebP, PUT with exactly the two headers the link was signed for; null when it got no answer. */
async function put(
  sending: PictureStateOf['sending'],
  target: UploadTarget,
  blob: Blob,
): Promise<Response | null> {
  const controller = new AbortController();
  sending.current = controller;
  return fetch(target.uploadUrl, {
    method: target.method,
    signal: controller.signal,
    // Exactly the two headers the link was signed for (the browser sets the length).
    headers: {
      'Content-Type': target.signed['Content-Type'] ?? '',
      'If-None-Match': target.signed['If-None-Match'] ?? '',
    },
    body: blob,
  })
    .catch(() => null)
    .finally(() => {
      if (sending.current === controller) sending.current = null;
    });
}

/** Granted: the picture is on the draft now, whether or not its file arrives; then its file goes up. */
async function upload(
  w: PictureWrites,
  picture: Prepared,
  target: UploadTarget,
  draftId: string,
  left: () => boolean,
) {
  const { s } = w;
  const shown: Shown = {
    url: picture.url,
    width: picture.width,
    height: picture.height,
    path: target.path ?? '',
    arrived: false,
    name: picture.file.name,
  };
  if (shown.path) {
    keepPictureName(w.owner, draftId, {
      path: shown.path,
      name: picture.file.name,
    });
  }
  s.setAttached(shown);
  w.knowPicture(shown.path || null);
  s.held.current = { picture, path: shown.path };
  const res = await put(s.sending, target, picture.blob);
  if (left()) return;
  // 412: this very file is there already (a replay of a request whose PUT went through).
  // Otherwise the request stays kept, so trying again replays it for the same path.
  if (!res || (!res.ok && res.status !== 412)) {
    return back(
      s,
      picture,
      true,
      ourSideProblem(undefined, 'Your story is saved.'),
    );
  }
  forgetAttempt(w.owner, 'image-request', draftId);
  s.held.current = null;
  const arrived = { ...shown, arrived: true };
  s.setAttached(arrived);
  s.setCutFrom(
    picture.photo ? { photo: picture.photo, path: shown.path } : null,
  );
  if (picture.photo) s.tidy([picture.photo]);
  s.setPhase({ at: 'done', ...arrived });
}

/** Adds the picture to the draft: asks for its upload, then sends its file. */
export async function addPicture(
  w: PictureWrites,
  picture: Prepared,
  granted: boolean,
  asked = 0,
): Promise<void> {
  const { s } = w;
  s.setProblem(null);
  s.setNotice(null);
  s.setPending(null);
  const gone = w.begin();
  s.setPhase({ at: 'sending', picture });
  /** The story's picture as this panel showed it when the person chose to add theirs. */
  const knew = s.attachedRef.current;
  // Left behind: signed out, another person, or (once it has one) another draft (Codex #140).
  let left = gone;
  try {
    const ready = await w.prepareDraft();
    if (gone()) return;
    if (typeof ready === 'string') return back(s, picture, granted, ready);
    left = () => gone() || w.current().draftId !== ready.draftId;
    const target = await w.request(
      picture.file,
      ready,
      {
        format: 'image',
        contentType: 'image/webp',
        fileSizeBytes: picture.blob.size,
        width: picture.width,
        height: picture.height,
        expectedImage: knew?.path ?? null,
      },
      gone,
    );
    if (left()) return;
    // No target: `prepare`'s reason is already shown (onProblem).
    if (!target) {
      s.setPhase({ at: 'preview', picture, granted });
      return;
    }
    await upload(w, picture, target, ready.draftId, left);
  } catch (err) {
    if (left()) return;
    await refused(w, err, picture, granted, asked, left);
  }
}

/** api-user refused the picture, or gave no answer. */
async function refused(
  w: PictureWrites,
  err: unknown,
  picture: Prepared,
  granted: boolean,
  asked: number,
  left: () => boolean,
): Promise<void> {
  if (err instanceof ApiUserProblem && err.problem.code === 'image_changed') {
    return changed(w, picture, w.current().draftId);
  }
  const which = agreementFor(err);
  if (which) {
    // Once they agree, the picture is asked for again: its kept request is replayed, so a
    // grant made before the refusal is finished rather than made (and counted) again.
    if (asked < AGREE_ASKS && (await w.agreeAgain(which))) {
      if (left()) return;
      return addPicture(w, picture, granted, asked + 1);
    }
    if (left()) return;
    return back(
      w.s,
      picture,
      granted,
      agreeFirstMessage(which, `add your ${w.noun}`),
    );
  }
  // No answer: it may have gone through, so it counts as on the draft (its path unknown).
  if (outcomeUnknown(err)) w.s.held.current = { picture, path: null };
  back(w.s, picture, granted || outcomeUnknown(err), refusal(err, w.noun));
}

/**
 * api-user refused the picture: the story has another one than the person saw (another tab or
 * window, or an earlier try whose answer was lost). Show the story's picture now; replacing it
 * is the person's choice, asked for with this picture in view.
 */
async function changed(w: PictureWrites, picture: Prepared, id: string | null) {
  const { s, noun } = w;
  const gone = w.begin();
  const left = () => gone() || w.current().draftId !== id;
  let now: Shown | null;
  try {
    if (!id) throw new Error('no draft');
    now = await read(w, id);
  } catch (err) {
    if (left()) return;
    s.setPhase({ at: 'preview', picture, granted: false });
    s.setProblem(ourSideProblem(err));
    return;
  }
  if (left()) return;
  s.setAttached(now);
  w.knowPicture(now?.path ?? null);
  if (now) {
    s.setPending(picture);
    s.setPhase({ at: 'done', ...now });
    s.setProblem(
      `Your story’s ${noun} was changed in another tab or window. This is the ${noun} it has now. To use the one you chose instead, choose “Replace with my ${noun}”.`,
    );
  } else {
    s.setPhase({ at: 'preview', picture, granted: false });
    s.setProblem(
      `Your story’s ${noun} was removed in another tab or window. Add yours again if you still want it.`,
    );
  }
}

/**
 * EditStory on the picture: removed. Its answer is used only by this run and for this draft: after sign-out, another person or another draft, nothing is
 * kept (no version written to the tab, no draft read again) and nothing shown (Codex #140).
 */
async function edit(
  w: PictureWrites,
  patch: { image: null },
  gone: () => boolean,
  again = false,
): Promise<string | null> {
  const { draftId: id, version } = w.current();
  if (!id || !version) return null;
  if (w.conflicted()) {
    w.s.setProblem(
      'Your story was changed in another tab or window. Reload to see the latest version first.',
    );
    return null;
  }
  const left = () => gone() || w.current().draftId !== id;
  try {
    const result = await w.calls.edit(id, version, patch);
    if (left()) return null;
    w.setVersion(result.version);
    return id;
  } catch (err) {
    if (left()) return null;
    if (err instanceof StaleVersion) {
      // Changed elsewhere: the draft's one check (REQ-SAV-001, KC-24). Sent again at the newer
      // version only when nothing the person wrote, chose or saw changed, and once.
      if (again) {
        w.changedElsewhere();
        return null;
      }
      if ((await w.whenStale()) !== 'same' || left()) return null;
      return edit(w, patch, gone, true);
    }
    w.s.setProblem(
      plainProblem(
        err,
        `Your ${w.noun} couldn’t be changed. Your story is saved; please try again.`,
        'Your story is saved.',
      ),
    );
    return null;
  }
}

/** Nothing shown any more, and what the person reads about it. */
function cleared(s: PictureStateOf, notice: string) {
  s.setPhase({ at: 'idle' });
  s.setNotice(notice);
}

/**
 * A replacement not granted is only on this device: the story keeps the picture it has. Which
 * one that is, and whether its file arrived, is read from the story, never assumed.
 */
async function discard(
  w: PictureWrites,
  id: string,
  gone: () => boolean,
  removed: string,
) {
  const { s } = w;
  const knew = s.attachedRef.current;
  let now: Shown | null;
  try {
    now = await read(w, id);
  } catch (err) {
    if (gone() || w.current().draftId !== id) return;
    s.setProblem(ourSideProblem(err));
    return;
  }
  if (gone() || w.current().draftId !== id) return;
  showKept(w, id, now, knew, removed);
}

/** The story's picture as read after a replacement was discarded, shown as it is. */
function showKept(
  w: PictureWrites,
  id: string,
  now: Shown | null,
  knew: Shown | null,
  removed: string,
) {
  const { s, noun } = w;
  s.setAttached(now);
  w.knowPicture(now?.path ?? null);
  if (!now) {
    forgetAttempt(w.owner, 'image-request', id);
    keepPictureName(w.owner, id, null);
    s.held.current = null;
    return cleared(s, knew ? `Your story has no ${noun}.` : removed);
  }
  const unfinished = s.held.current;
  if (!now.arrived && unfinished && unfinished.path === now.path) {
    // This tab's own picture whose upload didn't finish: "Try again" uploads it (same path).
    s.setPhase({ at: 'preview', picture: unfinished.picture, granted: true });
    s.setProblem(
      `Your earlier ${noun} didn’t finish uploading. Try again to finish, or remove it.`,
    );
    return;
  }
  s.setPhase({ at: 'done', ...now });
  if (now.arrived && knew?.path !== now.path) {
    s.setNotice(
      `Your story still has the ${noun} you added before. Remove it too if you don’t want it.`,
    );
  }
}

/** "Remove", or "Keep the earlier one" for a replacement not granted. */
export async function removePicture(w: PictureWrites) {
  const { s, noun } = w;
  const gone = w.begin();
  s.setProblem(null);
  s.setNotice(null);
  s.setPending(null);
  if (s.fileInput.current) s.fileInput.current.value = '';
  const removed =
    w.format === 'video'
      ? 'Thumbnail removed. Your video shows the thumbnail our video host picks.'
      : `${noun[0].toUpperCase()}${noun.slice(1)} removed.`;
  const id = w.current().draftId;
  // As the panel is now, after the wait: a save before it may have changed what it shows.
  const was = s.phaseRef.current;
  if (was.at === 'preview' && !was.granted) {
    if (!id) return cleared(s, removed);
    return discard(w, id, gone, removed);
  }
  // On the draft (added, or granted with its file still to arrive): taken off at the server
  // first, at the draft's version.
  if (was.at === 'done' || was.at === 'preview') {
    const edited = await edit(w, { image: null }, gone);
    if (!edited) return;
    forgetAttempt(w.owner, 'image-request', edited);
    keepPictureName(w.owner, edited, null);
    s.held.current = null;
    s.setAttached(null);
    w.knowPicture(null);
    s.setCutFrom(null);
  }
  cleared(s, removed);
}

/** api-user's refusal of the picture, in plain words. */
function refusal(err: unknown, noun: string): React.ReactNode {
  const restarting = restartWait(err);
  if (restarting !== undefined) {
    // The database restarting: named, with when to try again (Joel, 2026-11-09).
    return restartingProblem(err, restarting, 'Your story is saved.');
  }
  if (err instanceof StaleVersion) {
    return `Your story was changed in another tab or window. Please add your ${noun} again.`;
  }
  if (err instanceof ApiUserProblem) {
    const p = err.problem as ApiUserProblem['problem'] & {
      availableAt?: string;
    };
    if (p.code === 'upload_limit_reached' && p.availableAt) {
      const when = new Intl.DateTimeFormat('en-GB', {
        weekday: 'long',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Europe/London',
      }).format(new Date(p.availableAt));
      return `You’ve started as many uploads as you can for now. Your story is saved: you can add your ${noun} from ${when}.`;
    }
    // An admin lowered the largest picture file since this page read the limits.
    const errors = (p as { errors?: { pointer?: string }[] }).errors;
    if (
      p.code === 'validation_failed' &&
      errors?.some((e) => e.pointer === '/fileSizeBytes')
    ) {
      return tooLarge(null, null);
    }
  }
  // On our side: only the plain message (Joel, 2026-11-09); else the refusal's own words.
  return plainProblem(
    err,
    `Your ${noun} couldn’t be added. Your story is saved; please try again.`,
    'Your story is saved.',
  );
}
