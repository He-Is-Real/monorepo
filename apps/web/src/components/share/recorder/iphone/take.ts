/*
 * IPHONE-FROZEN (BR15). This module holds behaviour a real iPhone needs, proved only by the
 * iPhone checks in docs/runbooks/manual-release-tests.md ("Browser recording on iPhone"). Change
 * it only when unavoidable, and any change means running those iPhone checks again before the
 * release.
 * The Chromium tests that imitate it are apps/web/e2e/share-recorder-apple.e2e.ts.
 */

import {
  AUDIO_BITS_PER_SECOND,
  type RecordingFormat,
  VIDEO_BITS_PER_SECOND,
} from '../formats';

/** How long a recorder that stopped by itself is given to hand over its last piece. */
const LAST_PIECE_MS = 3000;

/** How a take ended: its file, or why there is none. */
export type TakeEnd =
  | { file: File; failed: boolean }
  /** Nothing was recorded. */
  | { problem: 'empty'; failed: boolean }
  /** The device couldn't hold the recording as one file (out of memory). */
  | { problem: 'memory'; failed: boolean };

export interface Take {
  pause: () => void;
  resume: () => void;
  /** Ends the take; `onEnd` follows once the recorder has handed over its last piece. */
  stop: () => void;
}

/**
 * One take (BR1, BR4): the browser's recorder over the live stream, held in memory in pieces until
 * it ends, then put together as one file. Nothing leaves the device here.
 *
 * - A piece is handed over every second (`start(1000)`), so a recorder that fails half way
 *   (Safari's has) still leaves what it recorded until then. An `error` stops the take and ends
 *   it with what it has, marked `failed`.
 * - The recorder may also stop by itself, when the camera is taken away for good: the take ends
 *   the same way, and the caller decides what to tell the person.
 * - Putting the pieces together can fail on a phone short of memory after a long take: that ends
 *   as `memory`, never as a thrown error, so the page can offer the other ways in.
 * - A recorder refused with the bit rates asked for (some versions of Safari) is made again with
 *   only the type. Null when even that is refused.
 */
export function startTake(
  stream: MediaStream,
  format: RecordingFormat,
  name: string,
  onEnd: (end: TakeEnd) => void,
): Take | null {
  const video = stream.getVideoTracks().length > 0;
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, {
      mimeType: format.mimeType,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
      ...(video ? { videoBitsPerSecond: VIDEO_BITS_PER_SECOND } : {}),
    });
  } catch {
    try {
      recorder = new MediaRecorder(stream, { mimeType: format.mimeType });
    } catch {
      return null;
    }
  }
  let pieces: Blob[] = [];
  let failed = false;
  let ended = false;
  /** The recorder said it stopped: every piece it had is handed over. */
  let stopped = false;
  /** The one wait for a recorder that stopped by itself (`stopOrEnd`), cleared when the take ends. */
  let lastPiece: number | undefined;
  const end = () => {
    if (ended) return;
    ended = true;
    window.clearTimeout(lastPiece);
    const kept = pieces;
    pieces = [];
    if (kept.length === 0) {
      onEnd({ problem: 'empty', failed });
      return;
    }
    let file: File;
    try {
      file = new File(kept, name, { type: format.contentType });
    } catch {
      onEnd({ problem: 'memory', failed });
      return;
    }
    onEnd({ file, failed });
  };
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) pieces.push(e.data);
  };
  recorder.onstop = () => {
    stopped = true;
    end();
  };
  recorder.onerror = () => {
    failed = true;
    stopOrEnd();
  };
  function stopOrEnd() {
    if (recorder.state === 'inactive') {
      // It stopped by itself (the camera taken away): its last piece and `stop` may still be on
      // their way, so the take ends with them. Should `stop` never come, it ends with what it has.
      if (stopped) end();
      else lastPiece ??= window.setTimeout(end, LAST_PIECE_MS);
      return;
    }
    try {
      recorder.stop();
    } catch {
      end();
    }
  }
  try {
    recorder.start(1000);
  } catch {
    return null;
  }
  return {
    pause: () => {
      try {
        if (recorder.state === 'recording') recorder.pause();
      } catch {
        // A recorder that can't pause keeps recording; the timer still stops.
      }
    },
    resume: () => {
      try {
        if (recorder.state === 'paused') recorder.resume();
      } catch {
        failed = true;
        stopOrEnd();
      }
    },
    stop: stopOrEnd,
  };
}
