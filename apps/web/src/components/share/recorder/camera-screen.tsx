'use client';

import { useEffect, useRef, useState } from 'react';
import {
  CameraFrame,
  cameraButtonVariants,
  Field,
  FieldLabel,
  Icon,
  Select,
  Text,
} from '@heisreal/web-ui';
import type { UploadFormat } from '../media-file';
import { showLive } from './iphone/preview';
import type { Ended, Recorder } from './use-recorder';

/**
 * The recorder's camera (or microphone) screens, on the CameraFrame: ready, recording, paused
 * (BR3: only the picture, the timer and the buttons; BR4; BR5's note at 1 minute left) and the
 * review before anything is sent (mockup 5). The preview is mirrored for the front camera only;
 * the recording itself is not (BR10).
 */

const main = cameraButtonVariants({ kind: 'main' });
const quiet = cameraButtonVariants({ kind: 'quiet' });

/** 0:00, 3:42, 15:00. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The live picture, or for sound alone the microphone in its place. */
function Live({
  recorder,
  format,
}: {
  recorder: Recorder;
  format: UploadFormat;
}) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (format === 'video') showLive(video.current, recorder.live);
  }, [format, recorder.live]);
  if (format === 'audio') {
    return <Icon name="microphone" tone="media" className="size-16" />;
  }
  return (
    <video
      ref={video}
      data-recorder-preview=""
      data-mirrored={recorder.facing === 'user' ? 'true' : 'false'}
      className={recorder.facing === 'user' ? '-scale-x-100' : ''}
      playsInline
      muted
      autoPlay
    />
  );
}

/** Moves focus to the screen's main button whenever the screen changes. */
function useFocusOnChange(at: string) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [at]);
  return ref;
}

/** The line above the buttons: paused, the 1-minute note (BR5), or the camera starting. */
function liveNote(
  { stage, nearLimit }: Recorder,
  format: UploadFormat,
  maxSeconds: number,
): string | null {
  if (stage.at === 'paused') {
    return stage.away
      ? 'Paused while this page was hidden. Resume when you’re ready.'
      : 'Paused.';
  }
  if (stage.at === 'recording' && nearLimit)
    return `1 minute left. Recording stops at ${clock(maxSeconds)}.`;
  if (stage.at === 'starting')
    return `Turning on your ${format === 'video' ? 'camera' : 'microphone'}…`;
  return null;
}

/**
 * On a computer, before recording: the Camera and Microphone lists (BR18, mockup 12). Picking one
 * turns the preview over to it; the lists wait while it turns on. Sound alone has the Microphone
 * list only.
 */
function DeviceLists({
  recorder,
  format,
}: {
  recorder: Recorder;
  format: UploadFormat;
}) {
  const { devices, stage } = recorder;
  if (!devices) return null;
  const lists = [
    ...(format === 'video'
      ? [{ which: 'camera' as const, label: 'Camera', items: devices.cameras }]
      : []),
    {
      which: 'microphone' as const,
      label: 'Microphone',
      items: devices.microphones,
    },
  ].filter((l) => l.items.length > 0);
  if (lists.length === 0) return null;
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2" data-recorder="devices">
      {lists.map((l) => (
        <Field key={l.which}>
          <div className="min-w-0">
            <FieldLabel>{l.label}</FieldLabel>
            <Select
              wrapperClassName="w-full"
              options={l.items.map((d) => ({ value: d.id, label: d.label }))}
              value={devices.using[l.which] ?? l.items[0].id}
              disabled={stage.at !== 'ready'}
              onValueChange={(id) => recorder.choose(l.which, id)}
            />
          </div>
        </Field>
      ))}
    </div>
  );
}

/** The camera on: Ready, Recording or Paused (and Starting, while the browser asks). */
export function LiveScreen({
  recorder,
  format,
  maxSeconds,
}: {
  recorder: Recorder;
  format: UploadFormat;
  maxSeconds: number;
}) {
  const { stage } = recorder;
  const focus = useFocusOnChange(stage.at);
  const video = format === 'video';
  const going = stage.at === 'recording' || stage.at === 'paused';
  const left = maxSeconds - recorder.seconds;
  const top = (
    <>
      <span className="flex items-center gap-2" data-recorder-timer="">
        {stage.at === 'recording' && (
          <Icon name="record" tone="danger" className="size-3" />
        )}
        <span>
          {clock(recorder.seconds)}
          {!going && ` / ${clock(maxSeconds)}`}
        </span>
      </span>
      {going && <span>{clock(left)} left</span>}
    </>
  );
  const note = liveNote(recorder, format, maxSeconds);
  return (
    <div>
      <CameraFrame
        label={video ? 'Camera' : 'Microphone'}
        fill={video}
        top={top}
        note={note && <span role="status">{note}</span>}
        controls={
          <>
            {(stage.at === 'ready' || stage.at === 'starting') && (
              <>
                <button
                  type="button"
                  className={quiet}
                  onClick={recorder.close}
                >
                  <Icon name="arrow-left" />
                  Back
                </button>
                <button
                  ref={focus}
                  type="button"
                  className={main}
                  disabled={stage.at !== 'ready'}
                  onClick={recorder.record}
                >
                  <Icon name="record" tone="danger" />
                  Record
                </button>
                {recorder.flippable && (
                  <button
                    type="button"
                    className={quiet}
                    aria-label="Flip camera"
                    onClick={recorder.flip}
                  >
                    <Icon name="flip-camera" />
                  </button>
                )}
              </>
            )}
            {stage.at === 'recording' && (
              <>
                <button
                  type="button"
                  className={quiet}
                  onClick={recorder.pause}
                >
                  <Icon name="pause" />
                  Pause
                </button>
                <button
                  ref={focus}
                  type="button"
                  className={main}
                  onClick={recorder.stop}
                >
                  <Icon name="stop" />
                  Stop
                </button>
              </>
            )}
            {stage.at === 'paused' && (
              <>
                <button
                  ref={focus}
                  type="button"
                  className={main}
                  onClick={recorder.resume}
                >
                  <Icon name="record" tone="danger" />
                  Resume
                </button>
                <button type="button" className={quiet} onClick={recorder.stop}>
                  <Icon name="stop" />
                  Stop
                </button>
              </>
            )}
          </>
        }
      >
        <Live recorder={recorder} format={format} />
      </CameraFrame>
      <DeviceLists recorder={recorder} format={format} />
    </div>
  );
}

const ENDED: Record<Ended, string | null> = {
  stopped: null,
  limit: 'Recording stopped at your time limit.',
  camera: 'Your camera or microphone stopped, so the recording ended there.',
  error:
    'Recording stopped early because of a problem in the browser. Here’s what was recorded.',
};

/** The review before anything is sent (mockup 5): play it, then "Use and upload this file" or Record again. */
export function ReviewScreen({
  recorder,
  format,
  file,
  seconds,
  ended,
  using,
  onUse,
}: {
  recorder: Recorder;
  format: UploadFormat;
  file: File;
  seconds: number;
  ended: Ended;
  /** "Use and upload this file" was chosen and its upload is starting: both buttons wait. */
  using: boolean;
  onUse: () => void;
}) {
  const focus = useFocusOnChange('review');
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  const video = format === 'video';
  return (
    <div data-recorder="review">
      <CameraFrame
        label="Your recording"
        fill={false}
        top={<span>Your recording, {clock(seconds)}</span>}
        note={ENDED[ended] && <span role="status">{ENDED[ended]}</span>}
        controls={
          <>
            <button
              ref={focus}
              type="button"
              className={main}
              disabled={using}
              onClick={onUse}
            >
              <Icon name="check" />
              Use and upload this file
            </button>
            <button
              type="button"
              className={quiet}
              disabled={using}
              onClick={recorder.again}
            >
              <Icon name="undo" />
              Record again
            </button>
          </>
        }
      >
        {url &&
          (video ? (
            <video
              src={url}
              controls
              playsInline
              className="object-contain!"
              aria-label="Your recording"
            />
          ) : (
            <audio src={url} controls aria-label="Your recording" />
          ))}
      </CameraFrame>
      <Text size="small" tone="quiet" className="mt-2">
        Record again deletes this one from your device. Nothing has been sent
        yet.
      </Text>
    </div>
  );
}
