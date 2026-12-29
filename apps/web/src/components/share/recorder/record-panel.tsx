'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon, Text } from '@heisreal/web-ui';
import type { UploadFormat } from '../media-file';
import { primary, secondary } from '../step-layout';
import { TITLE_ID, useTitleFirst } from '../title-first';
import { LiveScreen, ReviewScreen } from './camera-screen';
import { useLeaveGuard } from './leave-guard';
import { useRecorder } from './use-recorder';
import { Blocked, InAppBrowser, Intro } from './ways-out';

/** What "Use and upload this file" hands the upload panel: the file, its length as the recorder timed it, its type. */
export interface Recording {
  file: File;
  seconds: number;
  contentType: string;
}

/**
 * The second way in on the upload step (BR1 B, mockup 1): "Record now" opens the recorder in the
 * page; while it's open it stands in for the file chooser. "Use and upload this file" hands the recording to the
 * upload panel, which uploads it as it does a chosen file (BR1: same checks, limits and upload).
 * A file from the camera app or "Choose a file" on any of its screens goes the same way as a
 * chosen file (BR13). While a recording is only on this device, leaving asks first (BR6).
 *
 * The recorder lets the recording go only once its upload has started: from there the upload
 * panel keeps it (Retry, resume) and asks before leaving. Until then a refusal (no title, a save
 * or upload request that fails, a limit) leaves it at the review, with the panel's reason below.
 * The panel's own "Try again" for a recording comes back here (`again`), so every start of its
 * upload closes the review, and one take never starts two uploads.
 */
export function RecordPanel({
  format,
  maxSeconds,
  off,
  onOpen,
  onRecording,
  again,
  onFile,
  children,
}: {
  format: UploadFormat;
  /** The person's longest recording, in seconds (BR5). */
  maxSeconds: number;
  /** Busy, or a new file waits at a limit: Record now waits too. */
  off: boolean;
  /** Whether the recorder is open (the panel hides its chooser and status meanwhile). */
  onOpen: (open: boolean) => void;
  /** Answers true once the recording's upload has started; false keeps it at the review. */
  onRecording: (recording: Recording) => Promise<boolean>;
  /** Set to "Use and upload this file" for the recording at the review (null while there is none): the panel's Try again. */
  again: React.RefObject<(() => void) | null>;
  onFile: (file: File | undefined) => void;
  /** The file chooser, shown while the recorder is closed. */
  children: React.ReactNode;
}) {
  const recorder = useRecorder(format, maxSeconds);
  const { stage } = recorder;
  const guard = useLeaveGuard();
  const open = stage.at !== 'off';
  /** "Use and upload this file" was chosen and its upload is starting. */
  const [using, setUsing] = useState(false);
  /** The same, at once: a second "Use and upload this file" or Try again while one is starting does nothing. */
  const starting = useRef(false);

  const held =
    stage.at === 'recording' || stage.at === 'paused'
      ? Math.max(1, recorder.seconds)
      : stage.at === 'review'
        ? stage.seconds
        : null;
  useEffect(() => {
    guard.hold('recorder', held);
  }, [guard, held]);
  useEffect(() => () => guard.hold('recorder', null), [guard]);
  useEffect(() => onOpen(open), [onOpen, open]);
  /**
   * When the recorder closes, focus goes back to "Record now" if it was lost with the recorder's
   * screen (Back, or the full-screen recorder going): never taken from something else. With the
   * title cleared meanwhile, "Record now" is greyed out and can't take it: the title does.
   */
  const { waits, why } = useTitleFirst();
  const recordNow = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    const lost =
      document.activeElement === null ||
      document.activeElement === document.body;
    if (!closed || !lost) return;
    if (waits) document.getElementById(TITLE_ID)?.focus();
    else recordNow.current?.focus();
  }, [open]);

  /** "Use and upload this file": the recorder lets the recording go once its upload has started. */
  const use = async (file: File, seconds: number) => {
    if (starting.current) return;
    starting.current = true;
    setUsing(true);
    const started = await onRecording({
      file,
      seconds,
      contentType: file.type,
    }).catch(() => false);
    starting.current = false;
    setUsing(false);
    if (!started) return;
    guard.hold('recorder', null);
    recorder.close();
  };
  useEffect(() => {
    again.current =
      stage.at === 'review' ? () => void use(stage.file, stage.seconds) : null;
  });
  useEffect(() => () => void (again.current = null), [again]);

  /** A file from one of the recorder's screens: the recorder closes and the file goes on. */
  const fromScreen = (file: File | undefined) => {
    if (!file) return;
    recorder.close();
    onFile(file);
  };

  if (!open) {
    return (
      <div className="flex flex-col gap-4">
        <div
          className="flex flex-col items-center gap-2 rounded-xl border border-border p-5 text-center"
          data-recorder="entry"
        >
          <button
            ref={recordNow}
            type="button"
            className={waits ? secondary : primary}
            disabled={off || waits}
            aria-describedby={why}
            onClick={recorder.open}
          >
            <Icon name="record" />
            Record now
          </button>
          <Text size="small" tone="quiet">
            Use this device’s {format === 'video' ? 'camera' : 'microphone'}. Up
            to {Math.round(maxSeconds / 60)} minutes.
          </Text>
        </div>
        {children}
      </div>
    );
  }

  switch (stage.at) {
    case 'intro':
      return (
        <Intro
          format={format}
          cameraOff={stage.cameraOff}
          onTurnOn={() => void recorder.turnOn()}
          onBack={recorder.close}
        />
      );
    case 'in-app':
      return (
        <InAppBrowser
          format={format}
          onFile={fromScreen}
          onBack={recorder.close}
        />
      );
    case 'blocked':
      return (
        <Blocked
          format={format}
          problem={stage.problem}
          siteBlocked={stage.siteBlocked}
          onTryAgain={() => void recorder.turnOn()}
          onFile={fromScreen}
          onBack={recorder.close}
        />
      );
    case 'review':
      return (
        <ReviewScreen
          recorder={recorder}
          format={format}
          file={stage.file}
          seconds={stage.seconds}
          ended={stage.ended}
          using={using}
          onUse={() => void use(stage.file, stage.seconds)}
        />
      );
    default:
      return (
        <LiveScreen
          recorder={recorder}
          format={format}
          maxSeconds={maxSeconds}
        />
      );
  }
}
