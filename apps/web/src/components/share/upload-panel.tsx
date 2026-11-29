'use client';

import { plainProblem, restartingProblem } from '@/components/errors/problem';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Upload } from 'tus-js-client';
import { ApiUserProblem, restartWait, StaleVersion } from '@/lib/api-user';
import type { StaleOutcome } from './use-draft';
import { MAX_TRIES } from '@/lib/retries';
import { PREFIX } from '@/lib/share-storage';
import { stripMediaMetadata } from '@/lib/strip-media-metadata';
import { type MediaFacts, readMediaFacts } from '@/lib/video-shape';
import { formatWhen, UploadsLeft, uploadsState } from './allowance';
import { DropZone } from './drop-zone';
import type {
  ShareApi,
  SubmissionLimits,
  UploadRequest,
  UploadTarget,
} from './share-api';
import {
  AGREE_ASKS,
  AgreeAgain,
  agreeFirstMessage,
  agreementFirst,
  readAttempt,
  sameFile,
  useRuns,
  useUploadRequest,
} from './upload-request';
import { buttonVariants, Text, textLinkVariants } from '@heisreal/web-ui';

/**
 * A video or audio story's file (M2 plan PR 7): drag and drop or choose a file,
 * checked against the person's limits first (type, size, and length when the browser can read
 * it), then uploaded straight to Bunny Stream by TUS with the link api-user signed for the
 * draft's own video. Progress, pause and resume, cancel, and a retry that carries on from where
 * it stopped. After a reload the person chooses the same file again and it carries on: with the
 * same link while it lasts, then with a new one for the same video (`resume`). Choosing another
 * file replaces the draft's video (api-user deletes the old one at Bunny).
 *
 * What's uploaded is the file without where and on what it was recorded (M2, Joel 2026-11-06):
 * an MP4, MOV or M4A file's location and device boxes are blanked in place, the same size, with
 * its media untouched (`stripMediaMetadata`). Other files upload as they are.
 *
 * What's kept in this tab's storage, per person and draft: the file's name, size and date (to
 * know it again), whether it finished, and the current link (it lasts an hour). tus-js-client
 * keeps the upload's address per video and file in localStorage, removed once it finishes.
 *
 * A new upload's request (Codex #133 round 1) is kept there too until its answer settles it
 * (upload-request.ts, shared with the picture panel), so a retry after a lost answer replays the
 * same video without counting another.
 *
 * A request api-user refuses until the person agrees to a newer terms of use or testimony consent
 * (plan 4e) opens the flow's agree-again screen (`AgreeAgain`); once they agree, the same file is
 * asked for again (carrying on where it can), and if they go back the panel says why, with
 * "Try again".
 */

export type UploadFormat = 'video' | 'audio';

/** What the step around the panel needs to know. */
export type FileState =
  /** No file yet. */
  | 'none'
  /** Uploading, paused, or stopped by an error: not there yet. */
  | 'unfinished'
  /** This tab uploaded it all. */
  | 'uploaded'
  /** The story has a file from earlier (another tab or device): submit checks it arrived. */
  | 'earlier';

interface Kept {
  name: string;
  size: number;
  lastModified: number;
  videoId: string;
  done: boolean;
  target: UploadTarget;
}

const ACCEPT: Record<UploadFormat, string> = {
  video: 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm',
  audio:
    'audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/wave,.mp3,.m4a,.wav',
};
/** The types api-user accepts, by MIME type or, when the browser gives none, extension. */
const TYPES: Record<UploadFormat, Record<string, string>> = {
  video: {
    'video/mp4': 'video/mp4',
    'video/quicktime': 'video/quicktime',
    'video/webm': 'video/webm',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
  },
  audio: {
    'audio/mpeg': 'audio/mpeg',
    'audio/mp4': 'audio/mp4',
    'audio/x-m4a': 'audio/x-m4a',
    'audio/wav': 'audio/wav',
    'audio/x-wav': 'audio/x-wav',
    'audio/wave': 'audio/wave',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
  },
};
const KINDS: Record<UploadFormat, string> = {
  video: 'MP4, MOV or WebM',
  audio: 'MP3, M4A or WAV',
};
/** A link with less left than this is renewed before carrying on. */
const RENEW_MS = 5 * 60_000;
/** The waits before a failed piece's second and third tries (the retries rule). */
const UPLOAD_RETRY_DELAYS = [1000, 3000].slice(0, MAX_TRIES - 1);

// The library's button looks, on plain buttons and links; their words wrap at large
// text sizes rather than widening the page.
const primary = buttonVariants({ wrap: true });
const secondary = buttonVariants({ variant: 'outline', wrap: true });

export function formatBytes(n: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : Number(v.toFixed(v < 10 ? 1 : 0))} ${units[i]}`;
}

export function formatMinutes(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s} seconds`;
  return s
    ? `${m} minutes ${s} seconds`
    : m === 1
      ? '1 minute'
      : `${m} minutes`;
}

/** One file's types, size and length for the format: "MP4, MOV or WebM, up to 4 GB and 15 minutes." */
export function fileLimits(
  limits: SubmissionLimits['uploads'],
  format: UploadFormat,
): string {
  const bytes =
    format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
  return `${KINDS[format]}, up to ${formatBytes(bytes)} and ${formatMinutes(limits.maxDurationSeconds)}.`;
}

/** The content type api-user accepts for this file, or undefined if it's not one of them. */
export function contentTypeOf(
  file: { name: string; type: string },
  format: UploadFormat,
): string | undefined {
  const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0].toLowerCase() ?? '';
  return TYPES[format][file.type] ?? TYPES[format][ext];
}

const keptKey = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:upload:${draftId}`;
function readKept(owner: string, draftId: string): Kept | null {
  try {
    return JSON.parse(
      window.sessionStorage.getItem(keptKey(owner, draftId)) ?? 'null',
    ) as Kept | null;
  } catch {
    return null;
  }
}
/**
 * The name of the video or audio file this tab uploaded to the draft, for "check your story"
 * (Joel, 2026-11-14); null if this tab didn't finish one (another tab or device, or a reload in
 * a new tab: the name is never stored at the server).
 */
export function mediaName(owner: string, draftId: string): string | null {
  const k = readKept(owner, draftId);
  return k?.done ? k.name : null;
}
function writeKept(owner: string, draftId: string, kept: Kept | null) {
  try {
    if (kept) {
      window.sessionStorage.setItem(
        keptKey(owner, draftId),
        JSON.stringify(kept),
      );
    } else window.sessionStorage.removeItem(keptKey(owner, draftId));
  } catch {
    // storage blocked: this tab keeps it on screen only
  }
}
type Phase =
  | { at: 'idle' }
  | { at: 'checking'; name: string }
  | { at: 'uploading' | 'paused'; name: string; sent: number; total: number }
  | { at: 'failed'; name: string; sent: number; total: number }
  | { at: 'done'; name: string; total: number };

export function UploadPanel({
  calls,
  owner,
  format,
  limits,
  draftId,
  hasEarlierFile,
  prepare,
  setVersion,
  changedElsewhere,
  whenStale,
  onState,
  onCounted,
  onVideo,
  onReplaced,
}: {
  calls: ShareApi;
  owner: string;
  format: UploadFormat;
  limits: SubmissionLimits['uploads'];
  /** The draft, once it exists (the panel learns of a file uploaded to it before). */
  draftId: string | null;
  /** The story already has a file (from its last read). */
  hasEarlierFile: boolean;
  /**
   * Saves the draft (creating it once it has a title) and answers its id and version, or a
   * plain reason it can't yet.
   */
  prepare: () => Promise<{ draftId: string; version: number } | string>;
  setVersion: (version: number) => void;
  /** Reads the draft again after a `412` (as a save does); false once it can't be edited. */
  /** Asks to reload at once (a second `412` in a row). */
  changedElsewhere: () => void;
  /** The draft's one check after a `412` (REQ-SAV-001, KC-24). */
  whenStale: () => Promise<StaleOutcome>;
  onState: (state: FileState) => void;
  /** A new upload was counted, or refused for the limits: read them again. */
  onCounted: () => void;
  /**
   * The file this tab is uploading, with what the browser read of it (its shape, and whether it
   * plays here), once api-user gave it a link: what the thumbnail is cut to.
   */
  onVideo?: (file: File, facts: MediaFacts) => void;
  /** A new file replaced the story's (not carrying on with the same one), which takes the thumbnail off. */
  onReplaced?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  const [problem, setProblem] = useState<React.ReactNode>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useRef<Upload | null>(null);
  const current = useRef<{
    file: File;
    draftId: string;
    facts: MediaFacts;
  } | null>(null);
  const [kept, setKept] = useState<Kept | null>(null);
  const maxBytes =
    format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
  const noun = format === 'audio' ? 'audio file' : 'video';
  const agreeAgain = useContext(AgreeAgain);

  // A file this tab started for this draft before a reload.
  useEffect(() => {
    if (!draftId) return;
    const k = readKept(owner, draftId);
    setKept(k);
    if (k?.done) setPhase({ at: 'done', name: k.name, total: k.size });
  }, [owner, draftId]);

  // Cancelled here: the story's video is the one just abandoned, so there's no file to keep.
  const [cancelled, setCancelled] = useState(false);
  useEffect(() => {
    if (phase.at === 'done') onState('uploaded');
    else if (phase.at !== 'idle' || (kept && !kept.done)) onState('unfinished');
    else onState(hasEarlierFile && !cancelled ? 'earlier' : 'none');
  }, [phase.at, kept, hasEarlierFile, cancelled, onState]);

  // Each run's token (upload-request.ts): leaving the step or a newer run drops an older one's
  // late answers.
  const { begin, stop } = useRuns();

  // Leaving the step pauses the upload; it carries on when the person comes back to it.
  useEffect(() => () => void upload.current?.abort(), []);

  const remember = useCallback(
    (id: string, k: Kept | null) => {
      writeKept(owner, id, k);
      setKept(k);
    },
    [owner],
  );

  /** A new video for the file, once per request (upload-request.ts). */
  const newUpload = useUploadRequest({
    calls,
    owner,
    slot: 'upload-request',
    prepare,
    whenStale,
    changedElsewhere,
    setVersion,
    onProblem: setProblem,
    reuse: useCallback(
      (kept: { request: UploadRequest }, request: UploadRequest) =>
        kept.request.format === request.format,
      [],
    ),
  });

  /** A link for the file: the kept one while it lasts, else a new one for the same video. */
  const linkFor = useCallback(
    async (
      file: File,
      contentType: string,
      durationSeconds: number | undefined,
      gone: () => boolean,
    ): Promise<{ target: UploadTarget; draftId: string } | null> => {
      const ready = await prepare();
      if (gone()) return null;
      if (typeof ready === 'string') {
        setProblem(ready);
        return null;
      }
      const request: UploadRequest = {
        format,
        contentType,
        fileSizeBytes: file.size,
        ...(durationSeconds ? { durationSeconds } : {}),
      };
      const k = readKept(owner, ready.draftId);
      if (sameFile(k, file) && k && !k.done) {
        if (Date.parse(k.target.expiresAt) - Date.now() > RENEW_MS) {
          return { target: k.target, draftId: ready.draftId };
        }
        const resume = (at: { draftId: string; version: number }) =>
          calls.uploadUrl(at.draftId, at.version, { ...request, resume: true });
        try {
          let target;
          try {
            target = await resume(ready);
          } catch (err) {
            if (!(err instanceof StaleVersion) || gone()) throw err;
            // Changed elsewhere: the draft's one check (REQ-SAV-001, KC-24); asked once more at
            // the newer version only when nothing the person wrote, chose or saw changed.
            if ((await whenStale()) !== 'same' || gone()) return null;
            const now = await prepare();
            if (gone()) return null;
            if (typeof now === 'string') {
              setProblem(now);
              return null;
            }
            try {
              target = await resume(now);
            } catch (again) {
              if (again instanceof StaleVersion) changedElsewhere();
              throw again;
            }
          }
          if (gone()) return null;
          remember(ready.draftId, { ...k, target });
          return { target, draftId: ready.draftId };
        } catch (err) {
          if (gone()) return null;
          // Asked to reload: nothing more is asked for.
          if (err instanceof StaleVersion) return null;
          // Nothing left to carry on (it finished, or the video was replaced elsewhere): a
          // new upload below. (A resume writes nothing, so it needs no kept key.)
          if (!(
            err instanceof ApiUserProblem && err.code === 'nothing_to_resume'
          )) {
            throw err;
          }
        }
      }
      // A new video replaces the story's file once api-user has the request, answered or not
      // (Codex, PR 228 round 4): the finished record stops vouching for the old file before it's
      // sent, so a lost answer never leaves the old file's tick and name on "Review and submit".
      if (k?.done) remember(ready.draftId, null);
      const target = await newUpload(file, ready, request, gone);
      if (!target) return null;
      onCounted();
      onReplaced?.();
      remember(ready.draftId, {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        videoId: target.signed['VideoId'] ?? '',
        done: false,
        target,
      });
      return { target, draftId: ready.draftId };
    },
    [calls, format, newUpload, onCounted, onReplaced, owner, prepare, remember],
  );

  const run = useCallback(
    async (
      file: File,
      contentType: string,
      facts: MediaFacts,
      gone: () => boolean,
      asked = 0,
    ): Promise<void> => {
      const durationSeconds = facts.seconds;
      setProblem(null);
      setNotice(null);
      setPhase({ at: 'checking', name: file.name });
      let link;
      try {
        link = await linkFor(file, contentType, durationSeconds, gone);
      } catch (err) {
        if (gone()) return;
        const which = agreementFirst(err);
        if (which) {
          // Once they agree, the same file is asked for again: a kept request is replayed, so a
          // video made before the refusal carries on rather than being made (and counted) again.
          if (asked < AGREE_ASKS && (await agreeAgain(which))) {
            if (gone()) return;
            return run(file, contentType, facts, gone, asked + 1);
          }
          if (gone()) return;
          setPhase({ at: 'idle' });
          setProblem(
            <>
              {agreeFirstMessage(which, `upload your ${noun}`)}{' '}
              <button
                type="button"
                className={textLinkVariants({ kind: 'standalone' })}
                onClick={() => void run(file, contentType, facts, begin())}
              >
                Try again
              </button>
            </>,
          );
          return;
        }
        setPhase({ at: 'idle' });
        setProblem(refusal(err, noun));
        if (
          err instanceof ApiUserProblem &&
          err.code === 'upload_limit_reached'
        )
          onCounted();
        return;
      }
      if (gone()) return;
      if (!link) {
        setPhase({ at: 'idle' });
        return;
      }
      const { target, draftId: id } = link;
      const videoId = target.signed['VideoId'] ?? '';
      current.current = { file, draftId: id, facts };
      onVideo?.(file, facts);
      // The same bytes every time for the same file, so a resume carries on where it stopped.
      const body = await stripMediaMetadata(file);
      if (gone()) return;
      const tus = new Upload(body, {
        endpoint: target.uploadUrl,
        headers: target.signed,
        // Bunny's TUS metadata: the type, and a title that is the story id only.
        metadata: { filetype: contentType, title: id },
        fingerprint: async () =>
          `heisreal-${videoId}-${file.size}-${file.lastModified}`,
        storeFingerprintForResuming: true,
        removeFingerprintOnSuccess: true,
        // The retries rule: a piece is tried three times in all, the second after 1 s,
        // the third after 3 s (tus counts again once some of the file gets through).
        retryDelays: UPLOAD_RETRY_DELAYS,
        onProgress: (sent, total) =>
          setPhase({ at: 'uploading', name: file.name, sent, total }),
        onSuccess: () => {
          const k = readKept(owner, id);
          if (k) remember(id, { ...k, done: true });
          setPhase({ at: 'done', name: file.name, total: file.size });
        },
        onError: () => {
          setPhase((p) => ({
            at: 'failed',
            name: file.name,
            sent: 'sent' in p ? p.sent : 0,
            total: file.size,
          }));
        },
      });
      upload.current = tus;
      setPhase({ at: 'uploading', name: file.name, sent: 0, total: file.size });
      const previous = await tus.findPreviousUploads().catch(() => []);
      if (gone()) return;
      if (previous[0]) tus.resumeFromPreviousUpload(previous[0]);
      tus.start();
    },
    [agreeAgain, begin, linkFor, noun, onCounted, onVideo, owner, remember],
  );

  async function choose(file: File | undefined) {
    if (!file) return;
    // At a limit, a new file waits, however it comes (chooser or drop): only the file
    // this tab started, or a request whose answer was lost, carries on, as neither counts again.
    const until = uploadsState(limits).until;
    if (
      until &&
      !(kept && !kept.done && sameFile(kept, file)) &&
      !(
        draftId && sameFile(readAttempt(owner, 'upload-request', draftId), file)
      )
    ) {
      setProblem(
        `You’ve started as many uploads as you can for now. Your story is saved: you can upload your ${noun} from ${formatWhen(until)}.`,
      );
      return;
    }
    setCancelled(false);
    if (phase.at === 'uploading') upload.current?.abort();
    const contentType = contentTypeOf(file, format);
    if (!contentType) {
      setProblem(
        `That kind of file can’t be uploaded. Choose an ${KINDS[format]} file.`,
      );
      return;
    }
    if (file.size > maxBytes) {
      setProblem(
        `That file is ${formatBytes(file.size)}. The most you can upload is ${formatBytes(maxBytes)}: please choose a smaller one.`,
      );
      return;
    }
    setPhase({ at: 'checking', name: file.name });
    const gone = begin();
    const facts = await readMediaFacts(file, format);
    if (gone()) return;
    const seconds = facts.seconds;
    if (seconds && seconds > limits.maxDurationSeconds) {
      setPhase({ at: 'idle' });
      setProblem(
        `That ${noun} is ${formatMinutes(seconds)} long. The most you can upload is ${formatMinutes(limits.maxDurationSeconds)}: please choose a shorter one.`,
      );
      return;
    }
    await run(file, contentType, facts, gone);
  }

  function pause() {
    void upload.current?.abort();
    setPhase((p) => (p.at === 'uploading' ? { ...p, at: 'paused' } : p));
  }

  function carryOn() {
    const c = current.current;
    if (!c) return;
    const contentType = contentTypeOf(c.file, format);
    // Carrying on sends no length again (the link is for the same video).
    if (contentType)
      void run(
        c.file,
        contentType,
        { ...c.facts, seconds: undefined },
        begin(),
      );
  }

  function cancel() {
    stop();
    void upload.current?.abort();
    upload.current = null;
    const c = current.current;
    if (c) remember(c.draftId, null);
    current.current = null;
    setCancelled(true);
    setPhase({ at: 'idle' });
    setProblem(null);
    setNotice(
      `Upload cancelled. Your story is saved; choose your ${noun} when you’re ready.`,
    );
    if (fileInput.current) fileInput.current.value = '';
  }

  const percent =
    'total' in phase && 'sent' in phase && phase.total > 0
      ? Math.floor((phase.sent / phase.total) * 100)
      : 0;
  const busy = phase.at === 'uploading' || phase.at === 'checking';
  // At a limit, a new file waits: said here instead of answered with an error. Carrying
  // on with a file this tab started, or sending again a request whose answer was lost, counts
  // nothing new, so it stays open.
  const carriesOn =
    (kept && !kept.done) ||
    (!!draftId && !!readAttempt(owner, 'upload-request', draftId));
  const held = !!uploadsState(limits).until && !carriesOn && !busy;

  return (
    <div data-upload-phase={phase.at}>
      <DropZone onFile={(file) => void choose(file)}>
        <Text tone="quiet">
          {phase.at === 'done'
            ? `Want to use a different ${noun}? Drag it here, or`
            : `Drag your ${noun} here, or`}
        </Text>
        <label
          className={`${phase.at === 'done' ? secondary : primary} cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring ${busy || held ? 'pointer-events-none opacity-60' : ''}`}
        >
          {phase.at === 'done' ? 'Choose another file' : 'Choose a file'}
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT[format]}
            className="sr-only"
            disabled={busy || held}
            aria-describedby="upload-limits upload-allowance"
            onChange={(e) => {
              const chosen = e.target.files?.[0];
              // Emptied at once, so choosing the same file again (to try again) is a change.
              e.target.value = '';
              void choose(chosen);
            }}
          />
        </label>
        <Text id="upload-limits" size="small" tone="quiet">
          {fileLimits(limits, format)}
        </Text>
        <Text as="div" size="small" tone="quiet">
          <UploadsLeft limits={limits} noun={noun} id="upload-allowance" />
        </Text>
      </DropZone>

      {kept && !kept.done && phase.at === 'idle' && (
        <Text size="small" tone="normal" className="mt-4" role="status">
          Your upload of “{kept.name}” didn’t finish. Choose the same file again
          to carry on from where it stopped.
        </Text>
      )}
      {hasEarlierFile && !kept && !cancelled && phase.at === 'idle' && (
        <Text size="small" tone="quiet" className="mt-4">
          This story already has a {noun}. Choose a file only if you want to
          replace it.
        </Text>
      )}

      {phase.at === 'checking' && (
        <Text size="small" tone="quiet" className="mt-4" role="status">
          Getting “{phase.name}” ready…
        </Text>
      )}

      {(phase.at === 'uploading' ||
        phase.at === 'paused' ||
        phase.at === 'failed') && (
        <div className="mt-4">
          <Text size="small" className="mb-2 [overflow-wrap:anywhere]">
            {phase.name}: {formatBytes(phase.sent)} of{' '}
            {formatBytes(phase.total)}
          </Text>
          <div
            role="progressbar"
            aria-label={`Uploading ${phase.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-valuetext={`${percent}%`}
            className="h-3 overflow-hidden rounded-full bg-surface"
          >
            <div
              className="h-full bg-brand transition-[width]"
              style={{ width: `${percent}%` }}
            />
          </div>
          <Text size="small" tone="quiet" className="mt-2" role="status">
            {phase.at === 'uploading'
              ? `${percent}% uploaded. Keep this page open until it’s done.`
              : phase.at === 'paused'
                ? `Paused at ${percent}%.`
                : ''}
          </Text>
          {phase.at === 'failed' && (
            <Text role="alert" tone="danger" className="mt-2">
              The upload stopped. Your story is saved, and you can carry on from
              where it stopped.
            </Text>
          )}
          <div className="mt-3 flex flex-wrap gap-3">
            {phase.at === 'uploading' && (
              <button type="button" className={secondary} onClick={pause}>
                Pause
              </button>
            )}
            {phase.at === 'paused' && (
              <button type="button" className={primary} onClick={carryOn}>
                Resume
              </button>
            )}
            {phase.at === 'failed' && (
              <button type="button" className={primary} onClick={carryOn}>
                Try again
              </button>
            )}
            <button type="button" className={secondary} onClick={cancel}>
              Cancel upload
            </button>
          </div>
        </div>
      )}

      {phase.at === 'done' && (
        <Text
          weight="bold"
          className="mt-4 [overflow-wrap:anywhere]"
          role="status"
        >
          Uploaded: {phase.name} ({formatBytes(phase.total)})
        </Text>
      )}
      {notice && (
        <Text size="small" tone="quiet" className="mt-4" role="status">
          {notice}
        </Text>
      )}
      {problem && (
        <Text role="alert" tone="danger" className="mt-4">
          {problem}
        </Text>
      )}
    </div>
  );
}

/** api-user's refusal of RequestUpload, in plain words. */
function refusal(err: unknown, noun: string): React.ReactNode {
  const restarting = restartWait(err);
  if (restarting !== undefined) {
    // The database restarting: named, with when to try again (Joel, 2026-11-09).
    return restartingProblem(err, restarting, 'Your story is saved.');
  }
  if (err instanceof StaleVersion) {
    return 'Your story was changed in another tab or window. Please choose your file again.';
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
      return `You’ve started as many uploads as you can for now. Your story is saved: you can upload your ${noun} from ${when}.`;
    }
  }
  // On our side: only the plain message (Joel, 2026-11-09); else the refusal's own words.
  return plainProblem(
    err,
    `Your ${noun} couldn’t be uploaded. Your story is saved; please try again.`,
    'Your story is saved.',
  );
}
