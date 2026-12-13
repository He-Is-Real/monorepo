'use client';

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { StaleOutcome } from './use-draft';
import { clampAspect, encodeWebp } from './picture-encode';
import {
  decode,
  factsOf,
  type Photo,
  prepare,
  type Prepared,
  ready,
  release,
} from './picture-file';
import {
  keepPictureName,
  type Phase,
  pictureName,
  pictureOf,
  type PictureState,
  shownOf,
  usePictureState,
} from './picture-state';
import {
  PictureButtons,
  PictureChooser,
  PictureShown,
  PictureStatus,
  ThumbnailFrom,
  ThumbnailWaiting,
} from './picture-view';
import {
  addPicture,
  type PictureWrites,
  removePicture,
} from './picture-writes';
import type { ShareApi, StoryFormat, StoryPicture } from './share-api';
import {
  AgreeAgain,
  type Attempt,
  forgetAttempt,
  useRuns,
  useUploadRequest,
} from './upload-request';
import { ThumbnailCropper } from './thumbnail-crop';

// What the share flow reads of the panel's picture.
export { pictureName, type PictureState } from './picture-state';

/**
 * A story's picture (M2 plan PR 10): a written story's image, an audio story's
 * picture, or a video's own thumbnail (Joel, 2026-10-30), shown in place of Bunny's.
 *
 * The browser re-encodes the chosen photo to WebP on a canvas (picture-encode.ts), at most 2048 px
 * on its longer side, and a small one enlarged with hard pixel edges to about 1,000 px
 * (Joel 2026-11-21: no smallest size). A canvas carries no metadata, so EXIF (the camera, the time,
 * GPS) never leaves the device; the photo's own orientation is applied first. It checks the shape
 * (1:3..3:1) and the file's size and shows the result at its real shape, with the chosen
 * file's name. It has no description (Joel, 2026-11-14): readers show a neutral alt text.
 * Choosing a picture adds it straight away, as a video or audio file uploads once chosen (Joel,
 * 2026-11-09), except a video's thumbnail (thumbnail crop, Joel 2026-11-21): it's cut to the
 * video's shape first, and nothing is uploaded or saved until "Use this
 * thumbnail" or "Use this moment". The video's shape comes from the step (`video`); until
 * it's known the chooser waits with a plain line. A new video takes the thumbnail off.
 * Then the panel asks api-user for the upload (RequestUpload with `format: image`, the
 * same idempotent request as a video's: upload-request.ts), which puts the picture on the draft,
 * then PUTs the WebP straight to Bunny's storage with the presigned link. A line says whether it's
 * being prepared, uploading or added; one that failed keeps "Try again". Replacing or removing
 * it never deletes the old file (an approved copy may still show it; the clean-up sweep does).
 * The request is kept until the PUT succeeds or finds the file there (412): trying again after a
 * failed or lost PUT replays it, for the same path with a fresh link, never a new grant.
 *
 * What the draft has at the server (`attached`) is tracked apart from what's shown: a picture whose
 * grant went through is on the draft even while its PUT is still to succeed, so removing it is an
 * edit; a replacement not yet granted is only on this device, so discarding it keeps the picture
 * the story has. Every answer is used only by the run that asked, for the draft it asked about:
 * after sign-out, another person, or another draft, nothing is kept or shown (Codex #140).
 *
 * The server holds the facts (Codex #140 round 3), not this panel's memory:
 * - every request names the picture the person saw when they asked (`expectedImage`), and
 *   api-user refuses it (`409 image_changed`) if the story has another one by then, whatever its
 *   version. The panel then shows the story's picture and the person chooses to replace it;
 * - a picture counts as finished only once its PUT succeeded here, or the story says its file
 *   arrived (`image.uploaded`, which api-user checks at the storage). Discarding a replacement
 *   reads the story first and shows its picture as it is: one whose file never arrived stays
 *   unfinished, with "Try again" to upload it again when this tab still has it.
 *
 * A request refused until the person agrees to a newer terms of use or testimony consent (plan
 * 4e) opens the flow's agree-again screen (`AgreeAgain`); once they agree, the picture is asked
 * for again, and if they go back it stays to add, with the reason.
 */

/** The video a thumbnail is cut for (thumbnail crop; Joel 2026-11-21). */
export interface ThumbnailVideo {
  /** Its shape as shown, or null until it's known (then the chooser waits). */
  shape: { width: number; height: number } | null;
  /** Whether this tab has the video's file (else it's carried on from elsewhere). */
  inTab: boolean;
  /** This tab's video when this browser can play it: "A moment from your video". */
  playable: File | null;
  /** Steps each time a new video replaces the story's: the thumbnail comes off. */
  replaced: number;
}

const NOUN: Record<StoryFormat, string> = {
  written: 'picture',
  audio: 'picture',
  video: 'thumbnail',
};

/** The video's shape in words. */
const shapeName = (aspect: number) =>
  aspect > 1.01 ? 'landscape' : aspect < 0.99 ? 'portrait' : 'square';

/** Why a thumbnail came off when the video changed. */
const TAKEN_OFF =
  'We’ve taken your thumbnail off because you changed your video. Choose one again if you still want it.';

/** The photo the thumbnail shown was cut from here, if it was: "Change how it's cropped". */
const recropFrom = (
  phase: Phase,
  cutFrom: { photo: Photo; path: string } | null,
) => (phase.at === 'done' && cutFrom?.path === phase.path ? cutFrom : null);

/** What the panel shows now, from where the picture stands. */
function viewOf(
  phase: Phase,
  format: StoryFormat,
  aspect: number | null,
  video: ThumbnailVideo | undefined,
  cutFrom: { photo: Photo; path: string } | null,
  pending: Prepared | null,
) {
  const shown = pictureOf(phase);
  const cropping = phase.at === 'cropping' ? phase : null;
  /** A video's thumbnail waits until the video's shape is known. */
  const waiting = format === 'video' && !aspect;
  return {
    shown,
    cropping,
    waiting,
    busy: phase.at === 'reading' || phase.at === 'sending',
    /** "A moment from your video" only when this browser can play this tab's video. */
    moment:
      (format === 'video' && !waiting && !cropping && video?.playable) || null,
    recrop: !pending && !waiting ? recropFrom(phase, cutFrom) : null,
    /** A picture is shown or being cut: a chosen one would replace it. */
    another: !!(shown || cropping),
    hint: !shown && !cropping && phase.at === 'idle',
  };
}

export function ImagePanel({
  calls,
  owner,
  format,
  draftId,
  earlier,
  prepare: prepareDraft,
  setVersion,
  current,
  changedElsewhere,
  whenStale,
  knowPicture,
  onState,
  maxBytes,
  video,
  reloads = 0,
  conflicted = () => false,
}: {
  calls: ShareApi;
  owner: string;
  format: StoryFormat;
  draftId: string | null;
  /** The story's picture from its last read. */
  earlier: StoryPicture | null;
  /** Saves the draft (creating it when it can be) and answers its id and version, or a reason. */
  prepare: () => Promise<{ draftId: string; version: number } | string>;
  setVersion: (version: number) => void;
  current: () => { draftId: string | null; version: number | null };
  /** Asks to reload at once (a second `412` in a row). */
  changedElsewhere: () => void;
  /** The draft's one check after a `412` (REQ-SAV-001, KC-24). */
  whenStale: () => Promise<StaleOutcome>;
  /** Tells the draft the picture this panel put on, took off or read as the story's. */
  knowPicture: (path: string | null) => void;
  onState?: (state: PictureState) => void;
  /** The largest picture file (the limits' `uploads.imageMaxBytes`): checked before anything is sent. */
  maxBytes: number;
  /** A video story's video, which its thumbnail is cut to. */
  video?: ThumbnailVideo;
  /**
   * The draft's Reload count (REQ-SAV-001): after a Reload, the story's picture as read again
   * replaces what this panel shows, and a picture chosen here but not sent is dropped.
   */
  reloads?: number;
  /** The draft was refused as changed elsewhere and waits for Reload: nothing is written. */
  conflicted?: () => boolean;
}) {
  const noun = NOUN[format];
  const s = usePictureState(onState);
  const { phase, phaseRef, setPhase, attached, pending, problem, notice } = s;
  const { setProblem, setNotice, setPending, setAttached } = s;
  const { held, blobs, fileInput, photos, cutFrom, cutFromRef, tidy } = s;
  useEffect(() => {
    s.alive.current = true;
    // A panel mounted afresh tells the step where it starts: an earlier panel's state isn't its own (Codex #211).
    s.tell();
    return () => {
      s.alive.current = false;
      s.sending.current?.abort();
    };
  }, []);
  const { begin } = useRuns();
  const agreeAgain = useContext(AgreeAgain);
  useEffect(() => {
    const made = photos.current;
    return () => {
      for (const p of made) release(p);
      made.clear();
    };
  }, []);
  const [tab, setTab] = useState<'picture' | 'moment'>('picture');
  const aspect = video?.shape
    ? clampAspect(video.shape.width / video.shape.height)
    : null;

  // After the draft's Reload (REQ-SAV-001): what this panel shows of the story is dropped with
  // the page's other unsaved changes (a picture chosen but not sent, a crop, a message), and so
  // is the picture it last knew; the story's picture as read again then fills it below, and
  // none stays none.
  const seenReloads = useRef(reloads);
  useEffect(() => {
    if (seenReloads.current === reloads) return;
    seenReloads.current = reloads;
    const now = phaseRef.current;
    // A request already under way finishes as it is; the latch stops any new one.
    if (now.at === 'sending' || now.at === 'reading') return;
    setPending(null);
    setProblem(null);
    setNotice(null);
    setAttached(null);
    if (fileInput.current) fileInput.current.value = '';
    // A grant whose file didn't arrive is this page's too: its "Try again" and kept request go.
    // What the story has now (that picture, another, or none) is what's read again.
    held.current = null;
    if (draftId) forgetAttempt(owner, 'image-request', draftId);
    setPhase({ at: 'idle' });
    // Only when the draft reloads.
  }, [reloads]);

  // The picture the story already has (another tab, or before a reload).
  useEffect(() => {
    if (!earlier) return;
    const shown = shownOf(earlier, (path) =>
      draftId ? pictureName(owner, draftId, path) : null,
    );
    setAttached(shown);
    knowPicture(earlier.path);
    if (phaseRef.current.at === 'idle' && shown) {
      setPhase({ at: 'done', ...shown });
    }
    // Only when the story's picture is read again (its draft and person come with it).
  }, [earlier]);

  // A blob: link is freed once nothing shows it and it isn't the draft's picture (which a
  // discarded replacement goes back to).
  useEffect(() => {
    const inUse = [
      pictureOf(phase)?.src,
      attached?.url,
      pending?.url,
      held.current?.picture.url,
    ];
    for (const url of blobs.current) {
      if (inUse.includes(url)) continue;
      blobs.current.delete(url);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }, [phase, attached, pending]);
  useEffect(() => {
    const made = blobs.current;
    return () => {
      for (const url of made)
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };
  }, []);

  const request = useUploadRequest({
    calls,
    owner,
    slot: 'image-request',
    prepare: prepareDraft,
    whenStale,
    changedElsewhere,
    setVersion,
    onProblem: setProblem,
    // The kept request is sent again for the very same picture, as it was, for the picture it
    // named then: a replay of one that went through answers its own path, and one that didn't is
    // checked against the story's picture as any request is.
    reuse: useCallback(
      (kept: Attempt, req) =>
        JSON.stringify({ ...kept.request, expectedImage: undefined }) ===
        JSON.stringify({ ...req, expectedImage: undefined }),
      [],
    ),
    keep: true,
  });

  const writes: PictureWrites = {
    s,
    calls,
    owner,
    format,
    noun,
    prepareDraft,
    request,
    current,
    setVersion,
    knowPicture,
    whenStale,
    changedElsewhere,
    conflicted,
    begin,
    agreeAgain,
  };
  const add = (picture: Prepared, granted: boolean) =>
    addPicture(writes, picture, granted);

  /** Clears what the panel said, and starts preparing: answers the run's `gone()`. */
  const startReading = () => {
    setProblem(null);
    setNotice(null);
    setPending(null);
    const gone = begin();
    setPhase({ at: 'reading' });
    return gone;
  };

  async function choose(file: File | undefined) {
    if (!file) return;
    if (format === 'video') return cut(file);
    // Uploading from the moment it's chosen, so a Continue already waiting won't move on without it.
    const gone = startReading();
    const prepared = await prepare(file, maxBytes);
    if (gone()) return;
    if (typeof prepared === 'string') {
      setPhase({ at: 'idle' });
      setProblem(prepared);
      return;
    }
    blobs.current.add(prepared.url);
    // Added at once, no click needed (Joel, 2026-11-09); a failure stops at the preview.
    await add(prepared, false);
  }

  /** A video's thumbnail: the photo opens in the cropper, at the video's shape (nothing sent). */
  async function cut(file: File) {
    if (!aspect) return;
    const now = phaseRef.current;
    const before = now.at === 'cropping' ? now.before : now;
    const gone = startReading();
    const bitmap = await decode(file);
    if (gone()) {
      if (typeof bitmap !== 'string') bitmap.close();
      return;
    }
    if (typeof bitmap === 'string') {
      setPhase(before);
      setProblem(bitmap);
      return;
    }
    const photo: Photo = {
      url: URL.createObjectURL(file),
      bitmap,
      file: factsOf(file),
    };
    photos.current.add(photo);
    tidy([photo, cutFromRef.current?.photo]);
    setPhase({ at: 'cropping', photo, before });
  }

  /** "Use this thumbnail": the chosen part, redrawn and added. */
  async function applyCut(
    photo: Photo,
    before: Phase,
    pixels: { x: number; y: number; width: number; height: number },
  ) {
    setProblem(null);
    const gone = begin();
    setPhase({ at: 'reading' });
    const prepared = ready(
      await encodeWebp(photo.bitmap, pixels),
      photo.file,
      maxBytes,
    );
    if (gone()) return;
    if (typeof prepared === 'string') {
      setPhase({ at: 'cropping', photo, before });
      setProblem(prepared);
      return;
    }
    blobs.current.add(prepared.url);
    await add({ ...prepared, photo }, false);
  }

  /** "Use this moment": the video's frame, redrawn and added. */
  async function applyMoment(
    frame: HTMLVideoElement,
    rect: { x: number; y: number; width: number; height: number },
    name: string,
  ) {
    const before = phaseRef.current;
    const gone = startReading();
    const encoded = await encodeWebp(frame, rect);
    const prepared = ready(
      encoded,
      {
        name,
        size: typeof encoded === 'string' ? 0 : encoded.blob.size,
        lastModified: Date.now(),
      },
      maxBytes,
    );
    if (gone()) return;
    if (typeof prepared === 'string') {
      setPhase(before);
      setProblem(prepared);
      return;
    }
    blobs.current.add(prepared.url);
    // The frame becomes the thumbnail shown above: the video at that moment would show the same
    // picture a second time (owner 2026-12-13), so the panel goes back to "A picture".
    setTab('picture');
    await add(prepared, false);
  }

  // A new video takes the thumbnail off, whatever its shape, and says so. The database
  // already took it off in the write that accepted the video, so the panel only forgets
  // it: no request. A crop not yet used is dropped (nothing of it was sent).
  const replaced = video?.replaced ?? 0;
  const seenReplaced = useRef(replaced);
  useEffect(() => {
    if (replaced === seenReplaced.current) return;
    seenReplaced.current = replaced;
    const was = phaseRef.current;
    const showed = s.attachedRef.current !== null || was.at !== 'idle';
    begin();
    s.setCutFrom(null);
    tidy([]);
    setProblem(null);
    setPending(null);
    if (fileInput.current) fileInput.current.value = '';
    const id = current().draftId;
    if (id) {
      forgetAttempt(owner, 'image-request', id);
      keepPictureName(owner, id, null);
    }
    held.current = null;
    setAttached(null);
    knowPicture(null);
    setPhase({ at: 'idle' });
    setNotice(showed ? TAKEN_OFF : null);
    // Only when the step says the video was replaced.
  }, [replaced]);

  const { shown, busy, waiting, cropping, moment, recrop, another, hint } =
    viewOf(phase, format, aspect, video, cutFrom, pending);

  const chooser = (
    <PictureChooser
      format={format}
      noun={noun}
      another={another}
      hint={hint}
      busy={busy}
      fileInput={fileInput}
      onFile={(file) => void choose(file)}
    />
  );

  return (
    <div data-picture-phase={phase.at} className="flex flex-col gap-3">
      <PictureShown
        shown={shown}
        cropping={cropping?.photo ?? null}
        noun={noun}
      />
      {cropping && aspect && (
        <ThumbnailCropper
          // A new photo or shape starts centred again.
          key={`${cropping.photo.url} ${aspect}`}
          src={cropping.photo.url}
          aspect={aspect}
          shapeName={shapeName(aspect)}
          busy={busy}
          onUse={(pixels) =>
            void applyCut(cropping.photo, cropping.before, pixels)
          }
          onCancel={() => {
            setProblem(null);
            setPhase(cropping.before);
          }}
        />
      )}
      {waiting ? (
        <ThumbnailWaiting inTab={!!video?.inTab} />
      ) : moment ? (
        <ThumbnailFrom
          tab={tab}
          setTab={setTab}
          video={moment}
          busy={busy}
          onMoment={(frame, rect, name) => void applyMoment(frame, rect, name)}
          chooser={chooser}
        />
      ) : (
        chooser
      )}
      {shown && (
        <PictureButtons
          phase={phase}
          pending={pending}
          recrop={!!recrop}
          attached={attached}
          busy={busy}
          noun={noun}
          onAdd={(picture, granted) => void add(picture, granted)}
          onRecrop={() => {
            if (!recrop) return;
            setProblem(null);
            setNotice(null);
            setPhase({ at: 'cropping', photo: recrop.photo, before: phase });
          }}
          onRemove={() => void removePicture(writes)}
        />
      )}
      <PictureStatus
        phase={phase}
        pending={pending}
        notice={notice}
        problem={problem}
        noun={noun}
      />
    </div>
  );
}
