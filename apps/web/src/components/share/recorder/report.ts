import {
  type RecorderNotStarted,
  reportRecorderNotStarted,
} from '../../../lib/error-reports';
import type { CameraProblem } from './capture';

/**
 * The browser's error report when the recorder couldn't start (BR26 A, Joel 2026-12-13): the
 * outcome the person was shown, the name of getUserMedia's error from api-user's fixed list
 * (`other` for any other), and whether enumerateDevices listed a camera and a microphone. Never a
 * device's name or id, and never the error's message.
 */

/** The error names api-user takes (its `RecorderNotStarted.errorName`), but `other`. */
const ERROR_NAMES: ReadonlySet<string> = new Set([
  'NotAllowedError',
  'PermissionDeniedError',
  'SecurityError',
  'NotFoundError',
  'DevicesNotFoundError',
  'OverconstrainedError',
  'ConstraintNotSatisfiedError',
  'NotReadableError',
  'TrackStartError',
  'AbortError',
  'TypeError',
  'InvalidStateError',
  'NotSupportedError',
]);

function errorName(err: unknown): string {
  const name =
    err instanceof Error || err instanceof DOMException ? err.name : '';
  return ERROR_NAMES.has(name) ? name : 'other';
}

/** Whether a camera and a microphone are listed; nothing when the browser can't list them. */
async function listed(): Promise<
  Pick<RecorderNotStarted, 'cameraListed' | 'microphoneListed'>
> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return {
      cameraListed: all.some((d) => d.kind === 'videoinput'),
      microphoneListed: all.some((d) => d.kind === 'audioinput'),
    };
  } catch {
    return {};
  }
}

/**
 * Sends one report that the recorder couldn't start. Called after the page shows why, and never
 * awaited: it changes nothing the person sees, and never throws. `err` is getUserMedia's last
 * error; none when the browser gave none (no getUserMedia, no type we record).
 */
export async function reportNotStarted(
  problem: CameraProblem,
  err?: unknown,
): Promise<void> {
  try {
    reportRecorderNotStarted({
      outcome: problem.replace(/-/g, '_') as RecorderNotStarted['outcome'],
      ...(err === undefined ? {} : { errorName: errorName(err) }),
      ...(await listed()),
    });
  } catch {
    // A report is never worth a failure the person sees.
  }
}
