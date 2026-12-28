'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { UploadFormat } from '../media-file';
import {
  blockedForSite,
  type CameraProblem,
  canFlip,
  type Chosen,
  type Device,
  type Facing,
  inUse,
  listDevices,
  openCapture,
  stillListed,
  stopCapture,
} from './capture';
import { type RecordingFormat, recordingFormat } from './formats';
import { inAppBrowser } from './in-app-browser';
import { reportNotStarted } from './report';
import { touchScreen } from './touch-screen';
import { stillLive, watchInterruptions } from './iphone/interruptions';
import { startTake, type Take, type TakeEnd } from './iphone/take';

/** Why a take ended, for the review's note. */
export type Ended =
  /** The person pressed Stop. */
  | 'stopped'
  /** It reached the person's length limit (BR5). */
  | 'limit'
  /** The camera or microphone was taken away for good (BR15). */
  | 'camera'
  /** The browser's recorder failed (BR15). */
  | 'error';

/** Where the recorder is. */
export type Stage =
  /** Closed: the upload step shows its two ways in. */
  | { at: 'off' }
  /** Before asking for the camera (mockup 2); `cameraOff` when it was on and went. */
  | { at: 'intro'; cameraOff?: boolean }
  /** Inside Instagram, Facebook or WhatsApp (BR9). */
  | { at: 'in-app' }
  | { at: 'starting' }
  /** The recorder can't start or failed with nothing kept: the other ways in (BR13). */
  | {
      at: 'blocked';
      problem: CameraProblem | 'failed' | 'memory';
      /** For 'denied': the browser's setting for this site blocks it (it won't ask again). */
      siteBlocked?: boolean;
    }
  /** The camera is on, not recording yet. */
  | { at: 'ready' }
  | { at: 'recording' }
  /** `away`: paused because the person left the page (BR15). */
  | { at: 'paused'; away: boolean }
  | { at: 'review'; file: File; seconds: number; ended: Ended };

/** How long before the limit the note shows (BR5). */
const NOTE_BEFORE_MS = 60_000;
/** It stops just short of the limit, so the file is never over it once encoded. */
const STOP_BEFORE_MS = 500;

/**
 * The camera and microphone picked from the lists (BR18), kept for this visit only: in memory, so
 * a reload or a new tab starts with the browser's own again, and nothing is stored.
 */
let picked: Chosen = {};

/**
 * Whether a refusal is a picked camera or microphone that has gone (unplugged): the browser
 * couldn't find a device, or one picked is no longer listed. A picked one still listed that
 * didn't start (busy) stays picked (REQ-SHR-160).
 */
async function pickedGone(
  got: MediaStream | CameraProblem,
  choice: Chosen,
): Promise<boolean> {
  if (typeof got !== 'string' || !(choice.camera || choice.microphone))
    return false;
  if (got === 'denied' || got === 'unsupported') return false;
  if (got !== 'busy') return true;
  return !(await stillListed(choice));
}

/** "Recording 10 Dec 2026 14.03.mp4": the recorded file's name, as the upload shows it. */
function takeName(format: RecordingFormat): string {
  const when = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
    .format(new Date())
    .replace(',', '')
    .replace(':', '.');
  return `Recording ${when}.${format.extension}`;
}

/**
 * The recorder in the page (BR1 B): the camera (or microphone), one take at a time held in
 * memory, its own clock (the length sent with the upload, BR1), pause and resume as one file
 * (BR4), the limit's note and stop (BR5), Flip before recording (BR10) or on a computer the
 * camera and microphone lists (BR18), and what happens when
 * the camera is taken away (BR15). Nothing is sent from here: the review's "Use and upload this file" hands the
 * file to the upload panel.
 */
export function useRecorder(kind: UploadFormat, maxSeconds: number) {
  const [stage, setStage] = useState<Stage>({ at: 'off' });
  const [live, setLive] = useState<MediaStream | null>(null);
  const [facing, setFacing] = useState<Facing>('user');
  const [flippable, setFlippable] = useState(false);
  /** The lists (BR18): null on a phone or tablet, or until the camera is on. */
  const [devices, setDevices] = useState<{
    cameras: Device[];
    microphones: Device[];
    using: Chosen;
  } | null>(null);
  const [, setTick] = useState(0);
  const stream = useRef<MediaStream | null>(null);
  const take = useRef<Take | null>(null);
  const format = useRef<RecordingFormat | null>(null);
  /** Recorded time: what's banked, and when the running part started. */
  const clock = useRef<{ banked: number; since: number | null }>({
    banked: 0,
    since: null,
  });
  /** Why the page stopped the take; null while it runs (a stop by itself is the camera's). */
  const stopping = useRef<Ended | null>(null);
  /** A newer take or closing: an older take's end is let go. */
  const run = useRef(0);

  const elapsedMs = () => {
    const c = clock.current;
    return c.banked + (c.since === null ? 0 : performance.now() - c.since);
  };
  const bank = () => {
    const c = clock.current;
    if (c.since !== null) c.banked += performance.now() - c.since;
    c.since = null;
  };

  const release = useCallback(() => {
    stopCapture(stream.current);
    stream.current = null;
    setLive(null);
  }, []);

  /** Lets go of the take and the camera, ending wherever `next` says. */
  const drop = useCallback(
    (next: Stage) => {
      run.current += 1;
      const t = take.current;
      take.current = null;
      t?.stop();
      bank();
      release();
      setStage(next);
    },
    [release],
  );

  useEffect(() => () => drop({ at: 'off' }), [drop]);

  const open = useCallback(() => {
    if (inAppBrowser()) return setStage({ at: 'in-app' });
    format.current = recordingFormat(kind);
    if (format.current) return setStage({ at: 'intro' });
    setStage({ at: 'blocked', problem: 'unsupported' });
    void reportNotStarted();
  }, [kind]);

  const turnOn = useCallback(
    async (side: Facing = facing) => {
      release();
      setStage({ at: 'starting' });
      const mine = ++run.current;
      const touch = touchScreen();
      const choice = touch ? {} : picked;
      // getUserMedia's last error, for the error report (BR26 A). Nothing is awaited before
      // openCapture: getUserMedia stays first, in the click (REQ-SHR-165).
      let failure: unknown;
      const failed = (err: unknown) => {
        failure = err;
      };
      let got = await openCapture(kind, side, choice, failed);
      if (await pickedGone(got, choice)) {
        // A picked camera or microphone that has gone (unplugged): the browser's own instead.
        picked = {};
        if (mine === run.current) {
          failure = undefined;
          got = await openCapture(kind, side, {}, failed);
        }
      }
      if (mine !== run.current) {
        if (typeof got !== 'string') stopCapture(got);
        return;
      }
      if (typeof got === 'string') {
        // A refusal is the site's setting (Block chosen before) or not (the question closed, or
        // the device's settings keeping the browser from the camera): each has its own steps.
        const siteBlocked = got === 'denied' && (await blockedForSite(kind));
        if (mine !== run.current) return;
        setStage({ at: 'blocked', problem: got, siteBlocked });
        void reportNotStarted(failure);
        return;
      }
      stream.current = got;
      setLive(got);
      setFacing(side);
      setStage({ at: 'ready' });
      if (touch) {
        if (kind === 'video') setFlippable(await canFlip());
        return;
      }
      const found = await listDevices();
      if (mine !== run.current) return;
      setDevices({ ...found, using: inUse(got) });
    },
    [facing, kind, release],
  );

  /** A camera or microphone picked from a list (BR18): the preview changes to it, before recording only. */
  const choose = useCallback(
    (which: keyof Chosen, id: string) => {
      if (stage.at !== 'ready' || devices?.using[which] === id) return;
      picked = { ...picked, [which]: id };
      setDevices((d) => d && { ...d, using: { ...d.using, [which]: id } });
      void turnOn();
    },
    [stage.at, devices, turnOn],
  );

  /** The take's end: to the review, or to the other ways in when nothing could be kept. */
  const ended = useCallback(
    (mine: number, end: TakeEnd) => {
      if (mine !== run.current) return;
      take.current = null;
      bank();
      release();
      const why: Ended = end.failed ? 'error' : (stopping.current ?? 'camera');
      if ('problem' in end) {
        setStage({
          at: 'blocked',
          problem: end.problem === 'memory' ? 'memory' : 'failed',
        });
        return;
      }
      const seconds = Math.min(
        Math.max(1, Math.ceil(clock.current.banked / 1000)),
        maxSeconds,
      );
      setStage({ at: 'review', file: end.file, seconds, ended: why });
    },
    [maxSeconds, release],
  );

  const record = useCallback(() => {
    const s = stream.current;
    const f = format.current;
    if (!s || !f) return;
    const mine = ++run.current;
    stopping.current = null;
    const t = startTake(s, f, takeName(f), (end) => ended(mine, end));
    if (!t) {
      drop({ at: 'blocked', problem: 'unsupported' });
      void reportNotStarted();
      return;
    }
    take.current = t;
    clock.current = { banked: 0, since: performance.now() };
    setStage({ at: 'recording' });
  }, [drop, ended]);

  const stop = useCallback((why: Ended = 'stopped') => {
    if (!take.current) return;
    stopping.current ??= why;
    bank();
    take.current.stop();
  }, []);

  const pause = useCallback((away = false) => {
    if (!take.current) return;
    take.current.pause();
    bank();
    setStage({ at: 'paused', away });
  }, []);

  const resume = useCallback(() => {
    if (!take.current) return;
    if (!stillLive(stream.current)) {
      stop('camera');
      return;
    }
    take.current.resume();
    clock.current.since = performance.now();
    setStage({ at: 'recording' });
  }, [stop]);

  // The camera taken away (BR15): a take pauses when the page is left and ends when the camera
  // goes for good; a camera that goes before recording is asked for again.
  const at = stage.at;
  useEffect(() => {
    if (!live || !['ready', 'recording', 'paused'].includes(at)) return;
    return watchInterruptions(live, {
      away: () => {
        if (at === 'recording') pause(true);
      },
      ended: () => {
        if (at !== 'ready') return stop('camera');
        // Its other track's `ended`, or a stream already replaced: nothing left to let go of.
        if (stream.current !== live) return;
        // The screen changes now, but the lost stream's tracks stop in a task after the event (a
        // microtask is too soon): Chromium 161 crashes when a closing page stops one track from
        // inside the other's `ended`.
        stream.current = null;
        setTimeout(() => stopCapture(live));
        drop({ at: 'intro', cameraOff: true });
      },
    });
  }, [live, at, pause, stop, drop]);

  // The clock on screen, and the limit (BR5).
  useEffect(() => {
    if (at !== 'recording') return;
    const id = window.setInterval(() => {
      if (elapsedMs() >= maxSeconds * 1000 - STOP_BEFORE_MS) stop('limit');
      setTick((n) => n + 1);
    }, 250);
    return () => window.clearInterval(id);
  }, [at, maxSeconds, stop]);

  const elapsed = elapsedMs();
  return {
    stage,
    live,
    facing,
    /** Flip is offered only before recording, with a second camera, on a phone or tablet (BR10). */
    flippable: flippable && at === 'ready',
    /**
     * On a computer, the Camera and Microphone lists (BR18), with what is in use: shown before
     * recording only, waiting while the camera turns on. Null on a phone or tablet.
     */
    devices: at === 'ready' || at === 'starting' ? devices : null,
    choose,
    /** Recorded so far, in whole seconds. */
    seconds: Math.floor(elapsed / 1000),
    /** The 1-minute note (BR5). */
    nearLimit:
      maxSeconds * 1000 > NOTE_BEFORE_MS &&
      elapsed >= maxSeconds * 1000 - NOTE_BEFORE_MS,
    open,
    turnOn,
    flip: () => void turnOn(facing === 'user' ? 'environment' : 'user'),
    record,
    pause: () => pause(false),
    resume,
    stop: () => stop('stopped'),
    /** Back to the two ways in, dropping any take. */
    close: () => drop({ at: 'off' }),
    /** "Record again": this take is let go and the camera comes back on. */
    again: () => {
      drop({ at: 'starting' });
      void turnOn();
    },
  };
}

export type Recorder = ReturnType<typeof useRecorder>;
