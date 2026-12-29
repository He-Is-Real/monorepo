'use client';

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Upload } from 'tus-js-client';
import { ApiUserProblem } from '@/lib/api-user';
import type { StaleOutcome } from './use-draft';
import { MAX_TRIES } from '@/lib/retries';
import { stripMediaMetadata } from '@/lib/strip-media-metadata';
import { inTime, lookAtFile, type MediaFacts } from '@/lib/video-shape';
import { formatWhen, uploadsState } from './allowance';
import {
  checkFile,
  formatBytes,
  formatMinutes,
  INCOMPLETE_FILE,
  type UploadFormat,
} from './media-file';
import { useLeaveGuard } from './recorder/leave-guard';
import { RecordPanel, type Recording } from './recorder/record-panel';
import type { ShareApi, SubmissionLimits, UploadTarget } from './share-api';
import { readKept, uploadRefusal, useUploadLink } from './upload-link';
import {
  AGREE_ASKS,
  AgreeAgain,
  agreeFirstMessage,
  agreementFirst,
  readAttempt,
  sameFile,
  useRuns,
} from './upload-request';
import { TitleFirst } from './title-first';
import { Text, textLinkVariants } from '@heisreal/web-ui';
import { FileChooser, type Phase, UploadStatus } from './upload-view';

// What the share flow reads of the panel's file.
export { fileLimits } from './media-file';
export { mediaName } from './upload-link';

/**
 * A video or audio story's file (M2 plan PR 7): drag and drop or choose a file,
 * checked first (type, size, that it's all there, and its length when the browser or its header
 * says), then uploaded straight to Bunny Stream by TUS with the link api-user signed for the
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
 * know it again), whether it finished, and the current link (upload-link.ts). tus-js-client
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

/** How long taking a file's location and device out of it may take: it reads only the file's index. */
const STRIP_MS = 30_000;

/** The waits before a failed piece's second and third tries (the retries rule). */
const UPLOAD_RETRY_DELAYS = [1000, 3000].slice(0, MAX_TRIES - 1);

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
  onRecordingBusy,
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
  /**
   * BR19: true from "Record now" until the recording's upload has finished (the recorder open,
   * or its upload under way, paused or stopped by an error); the step's Continue waits meanwhile.
   */
  onRecordingBusy?: (busy: boolean) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  const [problem, setProblem] = useState<React.ReactNode>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useRef<Upload | null>(null);
  const current = useRef<{
    file: File;
    draftId: string;
    contentType: string;
    facts: MediaFacts;
    /** A recording made here: its length in seconds. */
    recording: number | null;
  } | null>(null);
  /** The recorder is open: it stands in for the chooser and the file's status. */
  const [recorderOpen, setRecorderOpen] = useState(false);
  /**
   * The story's file is a recording made here (its length in seconds), from the moment its upload
   * gets a link until it has uploaded, another file's upload replaces it, or it's cancelled: it
   * exists only in this tab, so meanwhile leaving asks first (BR6) and Continue waits (BR19), even
   * while a refusal (a resume, or a replacement file) leaves the panel idle.
   */
  const [recorded, setRecorded] = useState<number | null>(null);
  /** The recorder's "Use and upload this file" for the recording at its review, for Try again. */
  const recordingAgain = useRef<(() => void) | null>(null);
  const maxBytes =
    format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
  const noun = format === 'audio' ? 'audio file' : 'video';
  const agreeAgain = useContext(AgreeAgain);
  const titleFirst = useContext(TitleFirst);
  const { kept, setKept, remember, linkFor } = useUploadLink({
    calls,
    owner,
    format,
    prepare,
    whenStale,
    changedElsewhere,
    setVersion,
    setProblem,
    onCounted,
    onReplaced,
  });

  // A file this tab started for this draft before a reload.
  useEffect(() => {
    if (!draftId) return;
    const k = readKept(owner, draftId);
    setKept(k);
    if (k?.done) setPhase({ at: 'done', name: k.name, total: k.size });
  }, [owner, draftId, setKept]);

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

  const run = useCallback(
    async (
      file: File,
      contentType: string,
      facts: MediaFacts,
      gone: () => boolean,
      /**
       * How Try again sends it: a recording at the recorder's review goes back through its "Use
       * and upload this file"; null when the panel's status already offers it (a held recording).
       */
      again: (() => void) | null | undefined,
      /** The file is a recording made here (its length in seconds). */
      recording: number | null,
      asked = 0,
    ): Promise<boolean> => {
      /** The link was refused: said plainly, or the person is asked to agree first (plan 4e). */
      const refused = async (err: unknown): Promise<boolean> => {
        const which = agreementFirst(err);
        if (!which) {
          setPhase({ at: 'idle' });
          setProblem(uploadRefusal(err, noun));
          if (
            err instanceof ApiUserProblem &&
            err.code === 'upload_limit_reached'
          )
            onCounted();
          return false;
        }
        // Once they agree, the same file is asked for again: a kept request is replayed, so a
        // video made before the refusal carries on rather than being made (and counted) again.
        if (asked < AGREE_ASKS && (await agreeAgain(which))) {
          if (gone()) return false;
          return run(
            file,
            contentType,
            facts,
            gone,
            again,
            recording,
            asked + 1,
          );
        }
        if (gone()) return false;
        setPhase({ at: 'idle' });
        setProblem(
          <>
            {agreeFirstMessage(which, `upload your ${noun}`)}
            {again !== null && (
              <>
                {' '}
                <button
                  type="button"
                  className={textLinkVariants({ kind: 'standalone' })}
                  onClick={() =>
                    again
                      ? again()
                      : void run(
                          file,
                          contentType,
                          facts,
                          begin(),
                          undefined,
                          recording,
                        )
                  }
                >
                  Try again
                </button>
              </>
            )}
          </>,
        );
        return false;
      };
      setProblem(null);
      setNotice(null);
      setPhase({ at: 'checking', name: file.name });
      let link;
      try {
        link = await linkFor(file, contentType, facts.seconds, gone);
      } catch (err) {
        if (gone()) return false;
        return refused(err);
      }
      if (gone()) return false;
      if (!link) {
        setPhase({ at: 'idle' });
        return false;
      }
      const { target, draftId: id, fromStart } = link;
      current.current = { file, draftId: id, contentType, facts, recording };
      // From here this file is the story's: a recording is held until it has uploaded.
      setRecorded(recording);
      onVideo?.(file, facts);
      // The same bytes every time for the same file, so a resume carries on where it stopped.
      const body = await inTime(stripMediaMetadata(file), STRIP_MS);
      if (gone()) return false;
      if (!body) {
        // Never sent with its location still in it: it waits, as a stopped upload, for Try again.
        setPhase({ at: 'failed', name: file.name, sent: 0, total: file.size });
        return true;
      }
      const tus = tusUpload({
        body,
        file,
        contentType,
        storyId: id,
        target,
        setPhase,
        onSuccess: () => {
          const k = readKept(owner, id);
          if (k) remember(id, { ...k, done: true });
          // Uploaded: the recording is no longer only on this device, so a later refusal (a
          // replacement file refused) doesn't hold it again or offer to send it again.
          if (current.current?.file === file) {
            current.current = { ...current.current, recording: null };
            setRecorded(null);
          }
        },
      });
      upload.current = tus;
      setPhase({ at: 'uploading', name: file.name, sent: 0, total: file.size });
      const previous = await tus.findPreviousUploads().catch(() => []);
      if (gone()) return false;
      if (fromStart) {
        // Bunny dropped the unfinished upload when the link it began with ended (#340): its
        // address leads nowhere, so it's forgotten and the file is sent again from the start.
        forget(previous);
        setNotice(
          `Your upload stopped for too long, so your ${noun} is being sent again from the beginning.`,
        );
      } else if (previous[0]) {
        tus.resumeFromPreviousUpload(previous[0]);
      }
      tus.start();
      // From here a failure is the upload's own: it shows with Retry, and carries on from where
      // it stopped.
      return true;
    },
    [agreeAgain, begin, linkFor, noun, onCounted, onVideo, owner, remember],
  );

  /**
   * Whether this file carries on without counting again: the file this tab started, or a request
   * whose answer was lost.
   */
  const carriesOnWith = (file: File) =>
    (kept && !kept.done && sameFile(kept, file)) ||
    (!!draftId &&
      sameFile(readAttempt(owner, 'upload-request', draftId), file));

  async function choose(file: File | undefined) {
    if (!file) return;
    // At a limit, a new file waits, however it comes (chooser or drop): only the file
    // this tab started, or a request whose answer was lost, carries on, as neither counts again.
    const until = uploadsState(limits).until;
    if (until && !carriesOnWith(file)) {
      setProblem(
        `You’ve started as many uploads as you can for now. Your story is saved: you can upload your ${noun} from ${formatWhen(until)}.`,
      );
      return;
    }
    setCancelled(false);
    if (phase.at === 'uploading') upload.current?.abort();
    const checked = checkFile(file, format, maxBytes);
    if ('problem' in checked) {
      setProblem(checked.problem);
      return;
    }
    setPhase({ at: 'checking', name: file.name });
    const gone = begin();
    const { incomplete, facts } = await lookAtFile(file, format);
    if (gone()) return;
    if (incomplete) {
      setPhase({ at: 'idle' });
      setProblem(INCOMPLETE_FILE);
      return;
    }
    const seconds = facts.seconds;
    if (seconds && seconds > limits.maxDurationSeconds) {
      setPhase({ at: 'idle' });
      setProblem(
        `That ${noun} is ${formatMinutes(seconds)} long. The most you can upload is ${formatMinutes(limits.maxDurationSeconds)}: please choose a shorter one.`,
      );
      return;
    }
    await run(file, checked.contentType, facts, gone, undefined, null);
  }

  /**
   * "Use and upload this file" on the recorder's review (BR1): the recording goes the way a chosen file does,
   * with the length the recorder timed (a recorded file often has none in it) and its own type.
   * True once its upload has started; false when it couldn't (no title, the save or the
   * request refused, a limit), with the reason shown, so the recorder keeps it to try again.
   */
  async function takeRecording({
    file,
    seconds,
    contentType,
  }: Recording): Promise<boolean> {
    const until = uploadsState(limits).until;
    if (until) {
      setProblem(
        `You’ve started as many uploads as you can for now. Your story is saved: you can upload your ${noun} from ${formatWhen(until)}.`,
      );
      return false;
    }
    if (file.size > maxBytes) {
      setProblem(
        `Your recording is ${formatBytes(file.size)}. The most you can upload is ${formatBytes(maxBytes)}: please record a shorter one.`,
      );
      return false;
    }
    setCancelled(false);
    setPhase({ at: 'checking', name: file.name });
    const gone = begin();
    const { facts } = await lookAtFile(file, format);
    if (gone()) return false;
    return run(
      file,
      contentType,
      { ...facts, seconds },
      gone,
      () => {
        setProblem(null);
        recordingAgain.current?.();
      },
      seconds,
    );
  }

  useHoldRecording(recorded, phase.at, recorderOpen, onRecordingBusy);

  function pause() {
    void upload.current?.abort();
    setPhase((p) => (p.at === 'uploading' ? { ...p, at: 'paused' } : p));
  }

  async function carryOn() {
    const c = current.current;
    if (!c) return;
    // With the title cleared, what's paused or stopped stays as it is, and the reason shows.
    if (titleFirst) {
      const why = await prepare();
      if (typeof why === 'string') return setProblem(why);
    }
    // Carrying on sends no length again (the link is for the same video). A held recording's
    // Try again is the status's own, so a refusal's message doesn't offer a second one.
    void run(
      c.file,
      c.contentType,
      { ...c.facts, seconds: undefined },
      begin(),
      c.recording === null ? undefined : null,
      c.recording,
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
    setRecorded(null);
    setPhase({ at: 'idle' });
    setProblem(null);
    setNotice(
      `Upload cancelled. Your story is saved; choose your ${noun} when you’re ready.`,
    );
    if (fileInput.current) fileInput.current.value = '';
  }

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
      <RecordPanel
        format={format}
        maxSeconds={limits.maxDurationSeconds}
        off={busy || held}
        onOpen={setRecorderOpen}
        onRecording={takeRecording}
        again={recordingAgain}
        onFile={(file) => void choose(file)}
      >
        <FileChooser
          format={format}
          limits={limits}
          noun={noun}
          another={phase.at === 'done'}
          off={busy || held}
          fileInput={fileInput}
          onFile={(file) => void choose(file)}
        />
      </RecordPanel>
      <div hidden={recorderOpen}>
        <UploadStatus
          phase={phase}
          kept={kept}
          earlier={hasEarlierFile && !kept && !cancelled}
          recording={recorded !== null}
          noun={noun}
          pause={pause}
          carryOn={() => void carryOn()}
          cancel={cancel}
        />
      </div>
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

/**
 * A recording uploading, stopped part way, or refused on carrying on (the panel idle) is only on
 * this device until it's done (BR6). BR19: the step hears whether the recorder is open or such an
 * upload is unfinished.
 */
function useHoldRecording(
  recorded: number | null,
  at: Phase['at'],
  recorderOpen: boolean,
  onRecordingBusy: ((busy: boolean) => void) | undefined,
) {
  const guard = useLeaveGuard();
  const atRisk = recorded !== null && at !== 'done';
  useEffect(() => {
    guard.hold('upload', atRisk ? recorded : null);
  }, [guard, atRisk, recorded]);
  useEffect(() => () => guard.hold('upload', null), [guard]);
  const busy = recorderOpen || atRisk;
  useEffect(() => onRecordingBusy?.(busy), [onRecordingBusy, busy]);
}

/** Forgets the addresses tus-js-client kept of uploads Bunny has dropped (its localStorage keys). */
function forget(previous: { urlStorageKey: string }[]) {
  for (const { urlStorageKey } of previous) {
    try {
      window.localStorage.removeItem(urlStorageKey);
    } catch {
      // Storage off: tus-js-client keeps nothing there either.
    }
  }
}

/** The TUS upload of the file's bytes straight to Bunny Stream, with the link api-user signed. */
function tusUpload({
  body,
  file,
  contentType,
  storyId,
  target,
  setPhase,
  onSuccess,
}: {
  body: Blob | File;
  file: File;
  contentType: string;
  storyId: string;
  target: UploadTarget;
  setPhase: React.Dispatch<React.SetStateAction<Phase>>;
  /** Before the panel shows it done. */
  onSuccess: () => void;
}): Upload {
  const videoId = target.signed['VideoId'] ?? '';
  return new Upload(body, {
    endpoint: target.uploadUrl,
    headers: target.signed,
    // Bunny's TUS metadata: the type, and a title that is the story id only.
    metadata: { filetype: contentType, title: storyId },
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
      onSuccess();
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
}
