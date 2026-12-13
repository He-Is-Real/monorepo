import { act, renderHook, waitFor } from '@testing-library/react';
import { listDevices, openCapture } from './capture';
import { useRecorder } from './use-recorder';

/**
 * The camera and microphone lists (BR18) where Chromium's fake devices can't reach: what a picked
 * device is asked for, a picked device that has gone (unplugged), devices with no name, and a
 * phone or tablet getting no lists. jsdom has no camera, so getUserMedia and enumerateDevices are
 * stand-ins; the lists themselves are proved on Chromium in share-recorder-devices.e2e.ts.
 */

type Constraints = MediaStreamConstraints & {
  video: MediaTrackConstraints | boolean;
  audio: MediaTrackConstraints | boolean;
};

const track = (kind: 'video' | 'audio', deviceId: string) =>
  ({
    kind,
    readyState: 'live',
    stop: jest.fn(),
    getSettings: () => ({ deviceId }),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  }) as unknown as MediaStreamTrack;

const stream = (camera: string, microphone: string) => {
  const v = track('video', camera);
  const a = track('audio', microphone);
  return {
    getTracks: () => [v, a],
    getVideoTracks: () => [v],
    getAudioTracks: () => [a],
  } as unknown as MediaStream;
};

let asked: Constraints[];
let getUserMedia: jest.Mock;
let devices: Partial<MediaDeviceInfo>[];
let touch: boolean;

beforeEach(() => {
  asked = [];
  touch = false;
  devices = [
    { kind: 'videoinput', deviceId: 'cam-a', label: 'Desk camera' },
    { kind: 'videoinput', deviceId: 'cam-b', label: 'USB camera' },
    { kind: 'audioinput', deviceId: 'mic-a', label: 'Built-in microphone' },
    { kind: 'audioinput', deviceId: 'mic-b', label: '' },
    { kind: 'audioinput', deviceId: 'mic-b', label: '' },
    { kind: 'audiooutput', deviceId: 'out', label: 'Speakers' },
  ];
  getUserMedia = jest.fn(async (c: Constraints) => {
    asked.push(c);
    const want = (x: MediaTrackConstraints | boolean, fallback: string) =>
      typeof x === 'object' && x.deviceId
        ? (x.deviceId as { exact: string }).exact
        : fallback;
    return stream(want(c.video, 'cam-a'), want(c.audio, 'mic-a'));
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: async () => devices,
    },
  });
  window.matchMedia = ((q: string) => ({
    matches: touch,
    media: q,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = {
    isTypeSupported: () => true,
  };
});

test('a picked camera and microphone are asked for by their ids, not by the side the camera faces (REQ-SHR-159)', async () => {
  await openCapture('video', 'user', { camera: 'cam-b', microphone: 'mic-b' });
  expect(asked[0]).toEqual({
    audio: { deviceId: { exact: 'mic-b' } },
    video: {
      deviceId: { exact: 'cam-b' },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
  });
});

test('a picked camera that can’t give 1080p is asked for once more, still that camera (REQ-SHR-159)', async () => {
  getUserMedia.mockImplementationOnce(async (c: Constraints) => {
    asked.push(c);
    throw new DOMException('Too big', 'OverconstrainedError');
  });
  await openCapture('video', 'user', { camera: 'cam-b' });
  expect(asked[1]).toEqual({
    audio: true,
    video: { deviceId: { exact: 'cam-b' } },
  });
});

test('the lists name every camera and microphone once, numbering one with no name (REQ-SHR-158)', async () => {
  expect(await listDevices()).toEqual({
    cameras: [
      { id: 'cam-a', label: 'Desk camera' },
      { id: 'cam-b', label: 'USB camera' },
    ],
    microphones: [
      { id: 'mic-a', label: 'Built-in microphone' },
      { id: 'mic-b', label: 'Microphone 2' },
    ],
  });
});

async function cameraOn(r: { current: ReturnType<typeof useRecorder> }) {
  act(() => r.current.open());
  await act(() => r.current.turnOn());
  await waitFor(() => expect(r.current.stage.at).toBe('ready'));
}

test('a picked camera that has gone (unplugged) gives way to the browser’s own, and the lists show what is in use (REQ-SHR-159, REQ-SHR-160)', async () => {
  const { result, unmount } = renderHook(() => useRecorder('video', 900));
  await cameraOn(result);
  await waitFor(() => expect(result.current.devices).not.toBeNull());
  await act(async () => result.current.choose('camera', 'cam-b'));
  await waitFor(() =>
    expect(result.current.devices?.using.camera).toBe('cam-b'),
  );
  unmount();

  // The same visit, the recorder opened again: the picked camera first; it has gone, so it's
  // no longer listed.
  devices = devices.filter((d) => d.deviceId !== 'cam-b');
  getUserMedia.mockImplementationOnce(async (c: Constraints) => {
    asked.push(c);
    throw new DOMException('Gone', 'OverconstrainedError');
  });
  getUserMedia.mockImplementationOnce(async (c: Constraints) => {
    asked.push(c);
    throw new DOMException('Gone', 'OverconstrainedError');
  });
  const again = renderHook(() => useRecorder('video', 900));
  asked = [];
  await cameraOn(again.result);
  expect(asked.map((c) => (c.video as MediaTrackConstraints).deviceId)).toEqual(
    [{ exact: 'cam-b' }, { exact: 'cam-b' }, undefined],
  );
  await waitFor(() =>
    expect(again.result.current.devices?.using.camera).toBe('cam-a'),
  );
  again.unmount();
});

test('a phone or tablet gets no lists, and its camera is asked for by the side it faces (REQ-SHR-158)', async () => {
  touch = true;
  const { result, unmount } = renderHook(() => useRecorder('video', 900));
  await cameraOn(result);
  expect(result.current.devices).toBeNull();
  expect(
    (asked[asked.length - 1].video as MediaTrackConstraints).facingMode,
  ).toEqual({ ideal: 'user' });
  unmount();
});
