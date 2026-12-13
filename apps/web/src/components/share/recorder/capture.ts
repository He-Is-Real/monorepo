import type { UploadFormat } from '../media-file';

/**
 * Turning on the camera and microphone (BR7, BR10, BR13, BR18): the front camera first, or on a
 * computer the camera and microphone picked from the lists, asking for 1080p (the camera's best
 * below it otherwise: `ideal`, never `exact`, so no camera is refused for its size). A refusal comes back as one of a few plain kinds, each with its own words on the
 * camera-blocked screen and the same ways out (the camera app, "Choose a file").
 */

export type Facing = 'user' | 'environment';

/** Why the camera or microphone couldn't be used. */
export type CameraProblem =
  /** The person (or the browser's settings, or an earlier "no") didn't allow it. */
  | 'denied'
  /**
   * Nothing the story needs: no camera and no microphone for a video, no microphone for a
   * sound story. The browser asks nothing when a device is missing.
   */
  | 'missing'
  /** A video with a microphone but no camera. */
  | 'no-camera'
  /** A video with a camera but no microphone (a video asks for both together). */
  | 'no-microphone'
  /** A video's devices not found, and the browser can't list which it has: neither is blamed. */
  | 'not-found'
  /** Another app or tab is using it, or the system wouldn't start it. */
  | 'busy'
  /** This browser can't record here (no recorder, or no type we take). */
  | 'unsupported';

/** The camera and microphone the person picked from the lists (BR18); unset: the browser's own. */
export interface Chosen {
  camera?: string;
  microphone?: string;
}

function constraints(
  kind: UploadFormat,
  facing: Facing,
  loose: boolean,
  chosen: Chosen,
): MediaStreamConstraints {
  const audio: MediaTrackConstraints | true = chosen.microphone
    ? { deviceId: { exact: chosen.microphone } }
    : true;
  if (kind === 'audio') return { audio, video: false };
  // A picked camera is asked for by its id; otherwise by the side it faces (BR10).
  const which: MediaTrackConstraints = chosen.camera
    ? { deviceId: { exact: chosen.camera } }
    : { facingMode: { ideal: facing } };
  return {
    audio,
    video: loose
      ? chosen.camera
        ? which
        : true
      : { ...which, width: { ideal: 1920 }, height: { ideal: 1080 } },
  };
}

/** The browser's error, as one of our kinds. */
export function cameraProblem(err: unknown): CameraProblem {
  const name =
    err instanceof Error || err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'missing';
    case 'TypeError':
      return 'unsupported';
    default:
      // NotReadableError, TrackStartError, AbortError and anything new: the device didn't start.
      return 'busy';
  }
}

/**
 * For a video the browser couldn't find devices for: which one this device lacks, from the
 * kinds enumerateDevices lists (it lists each kind present even before the camera is allowed).
 * Both there: they didn't start ('busy'). The browser can't list them: 'not-found', blaming neither.
 */
async function whichMissing(): Promise<CameraProblem> {
  let all: MediaDeviceInfo[];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return 'not-found';
  }
  const camera = all.some((d) => d.kind === 'videoinput');
  const microphone = all.some((d) => d.kind === 'audioinput');
  if (camera && microphone) return 'busy';
  if (camera) return 'no-microphone';
  if (microphone) return 'no-camera';
  return 'missing';
}

/**
 * The live camera and microphone (or the microphone alone), or the reason it can't be had. A
 * camera that can't give what was asked (OverconstrainedError) is asked once more for anything.
 * A video still missing a device says which one is missing. `failed` hears each error
 * getUserMedia gives, for the error report (BR26 A).
 */
export async function openCapture(
  kind: UploadFormat,
  facing: Facing,
  chosen: Chosen = {},
  failed?: (err: unknown) => void,
): Promise<MediaStream | CameraProblem> {
  if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
  try {
    return await navigator.mediaDevices.getUserMedia(
      constraints(kind, facing, false, chosen),
    );
  } catch (err) {
    failed?.(err);
    const problem = cameraProblem(err);
    if (problem !== 'missing' || kind === 'audio') return problem;
    if ((err as Error).name !== 'OverconstrainedError') return whichMissing();
  }
  try {
    return await navigator.mediaDevices.getUserMedia(
      constraints(kind, facing, true, chosen),
    );
  } catch (err) {
    failed?.(err);
    const problem = cameraProblem(err);
    return problem === 'missing' ? whichMissing() : problem;
  }
}

/**
 * Whether the browser's setting for this site blocks the camera or the microphone the story
 * needs, so it won't ask again until the person changes it. False when the browser can't say
 * (the Permissions API, or its 'camera' and 'microphone' names, missing).
 */
export async function blockedForSite(kind: UploadFormat): Promise<boolean> {
  const names = kind === 'video' ? ['camera', 'microphone'] : ['microphone'];
  const states = await Promise.all(
    names.map((name) =>
      navigator.permissions
        ?.query({ name: name as PermissionName })
        .then((s) => s.state)
        .catch(() => undefined),
    ),
  );
  return states.includes('denied');
}

/**
 * Whether the camera and microphone picked from the lists are still listed, so a refusal isn't
 * them having gone (unplugged). True when the browser can't list them: no sign they've gone.
 */
export async function stillListed(chosen: Chosen): Promise<boolean> {
  let all: MediaDeviceInfo[];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return true;
  }
  const listed = (kind: MediaDeviceKind, id?: string) =>
    !id || all.some((d) => d.kind === kind && d.deviceId === id);
  return (
    listed('videoinput', chosen.camera) &&
    listed('audioinput', chosen.microphone)
  );
}

/** Whether there's a second camera to flip to (asked only once the camera is allowed). */
export async function canFlip(): Promise<boolean> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput').length > 1;
  } catch {
    return false;
  }
}

/** One camera or microphone in a list (BR18). */
export interface Device {
  id: string;
  label: string;
}

/**
 * The cameras and microphones this computer has, for the lists (BR18). Asked only once the camera
 * or microphone is allowed: before that the browser gives no names. A device with no name is
 * numbered ("Camera 2").
 */
export async function listDevices(): Promise<{
  cameras: Device[];
  microphones: Device[];
}> {
  let all: MediaDeviceInfo[] = [];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {
    // No lists: the browser's own camera and microphone stay.
  }
  const of = (kind: MediaDeviceKind, noun: string): Device[] => {
    const ids = all
      .filter((d) => d.kind === kind && d.deviceId)
      .map((d) => d.deviceId);
    return [...new Set(ids)].map((id, i) => ({
      id,
      label:
        all.find((d) => d.kind === kind && d.deviceId === id && d.label)
          ?.label || `${noun} ${i + 1}`,
    }));
  };
  return {
    cameras: of('videoinput', 'Camera'),
    microphones: of('audioinput', 'Microphone'),
  };
}

/** The camera and microphone the stream is using, by device id. */
export function inUse(stream: MediaStream): Chosen {
  const id = (t: MediaStreamTrack | undefined) =>
    t?.getSettings().deviceId || undefined;
  return {
    camera: id(stream.getVideoTracks()[0]),
    microphone: id(stream.getAudioTracks()[0]),
  };
}

/** Every track of the stream stopped: the camera light goes off. */
export function stopCapture(stream: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}
