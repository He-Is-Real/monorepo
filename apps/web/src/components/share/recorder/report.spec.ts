import { act, renderHook, waitFor } from '@testing-library/react';
import { setErrorReportsUrl } from '../../../lib/error-reports';
import { useRecorder } from './use-recorder';

/**
 * When the recorder can't start, the browser sends one error report (BR26 A, Joel 2026-12-13):
 * the outcome the person was shown, the browser's error name from a fixed list, and whether a
 * camera and a microphone were listed. Never a device's name or id. jsdom has no camera, so
 * getUserMedia and enumerateDevices are stand-ins; each outcome's screen is proved on Chromium in
 * the share-recorder e2e tests, and one report end to end in share-recorder-missing.e2e.ts.
 */

const CAMERA = { kind: 'videoinput', deviceId: 'cam-a', label: 'Desk camera' };
const MIC = {
  kind: 'audioinput',
  deviceId: 'mic-a',
  label: 'Built-in microphone',
};

let devices: Partial<MediaDeviceInfo>[] | 'none';
let getUserMedia: jest.Mock;
let sent: Record<string, unknown>[];
let fetchMock: jest.Mock;

const refuse = (name: string) =>
  jest.fn(async () => {
    throw new DOMException('Refused', name);
  });

beforeEach(() => {
  devices = [CAMERA, MIC];
  sent = [];
  getUserMedia = refuse('NotReadableError');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: (c: MediaStreamConstraints) => getUserMedia(c),
      enumerateDevices: async () => {
        if (devices === 'none')
          throw new DOMException('No', 'NotSupportedError');
        return devices;
      },
    },
  });
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = {
    isTypeSupported: () => true,
  };
  fetchMock = jest.fn(async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return { status: 204 } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  setErrorReportsUrl('https://api-user.example');
});

/** Record now → Turn on camera: getUserMedia is asked in the same turn, before anything is awaited. */
async function turnOn(kind: 'video' | 'audio' = 'video') {
  const r = renderHook(() => useRecorder(kind, 900));
  act(() => r.result.current.open());
  let done: Promise<void> | undefined;
  act(() => {
    done = r.result.current.turnOn();
  });
  const asked = getUserMedia.mock.calls.length;
  await act(() => done);
  await waitFor(() => expect(r.result.current.stage.at).toBe('blocked'));
  return { ...r, askedAtOnce: asked };
}

const reports = () => sent.filter((r) => r['kind'] === 'recorder_not_started');

test.each([
  {
    what: 'no microphone found: not-found, with the camera listed and the microphone not',
    gum: () => refuse('NotFoundError'),
    listed: [CAMERA],
    recorder: {
      outcome: 'no_microphone',
      errorName: 'NotFoundError',
      cameraListed: true,
      microphoneListed: false,
    },
  },
  {
    what: 'busy: the device wouldn’t start',
    gum: () => refuse('NotReadableError'),
    listed: [CAMERA, MIC],
    recorder: {
      outcome: 'busy',
      errorName: 'NotReadableError',
      cameraListed: true,
      microphoneListed: true,
    },
  },
  {
    what: 'denied: the person or the browser said no',
    gum: () => refuse('NotAllowedError'),
    listed: [CAMERA, MIC],
    recorder: {
      outcome: 'denied',
      errorName: 'NotAllowedError',
      cameraListed: true,
      microphoneListed: true,
    },
  },
  {
    what: 'an error name not on the list is sent as other',
    gum: () => refuse('SomeNewBrowserError'),
    listed: [MIC],
    recorder: {
      outcome: 'busy',
      errorName: 'other',
      cameraListed: false,
      microphoneListed: true,
    },
  },
])(
  '$what: one report, with the outcome, error name and which devices were listed, never their names (REQ-ERR-046, REQ-SHR-165)',
  async ({ gum, listed, recorder }) => {
    getUserMedia = gum();
    devices = listed;
    const { result, unmount, askedAtOnce } = await turnOn();
    expect(askedAtOnce).toBe(1);
    await waitFor(() => expect(reports()).toHaveLength(1));
    expect(reports()[0]).toEqual({
      reference: expect.stringMatching(/^[0-9a-f-]{36}$/),
      route: '/',
      kind: 'recorder_not_started',
      recorder,
    });
    expect(JSON.stringify(sent)).not.toMatch(
      /Desk camera|Built-in|cam-a|mic-a/,
    );
    expect(result.current.stage).toMatchObject({
      at: 'blocked',
      problem: recorder.outcome.replace('_', '-'),
    });
    unmount();
  },
);

test('unsupported: a browser with no getUserMedia is found at Record now, and sends the outcome alone (REQ-ERR-046)', async () => {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: undefined,
  });
  const { result, unmount } = renderHook(() => useRecorder('video', 900));
  act(() => result.current.open());
  expect(result.current.stage).toEqual({
    at: 'blocked',
    problem: 'unsupported',
  });
  await waitFor(() => expect(reports()).toHaveLength(1));
  expect(reports()[0]['recorder']).toEqual({ outcome: 'unsupported' });
  unmount();
});

test('unsupported: getUserMedia refusing with a TypeError sends its name and the listed devices (REQ-ERR-046)', async () => {
  getUserMedia = refuse('TypeError');
  const { result, unmount } = await turnOn();
  expect(result.current.stage).toMatchObject({ problem: 'unsupported' });
  await waitFor(() => expect(reports()).toHaveLength(1));
  expect(reports()[0]['recorder']).toEqual({
    outcome: 'unsupported',
    errorName: 'TypeError',
    cameraListed: true,
    microphoneListed: true,
  });
  unmount();
});

test('a browser that can’t list its devices sends no listed fields, and the page shows the same (REQ-ERR-046, REQ-SHR-166)', async () => {
  getUserMedia = refuse('NotFoundError');
  devices = 'none';
  const { result, unmount } = await turnOn();
  await waitFor(() => expect(reports()).toHaveLength(1));
  expect(reports()[0]['recorder']).toEqual({
    outcome: 'not_found',
    errorName: 'NotFoundError',
  });
  expect(result.current.stage).toMatchObject({ problem: 'not-found' });
  unmount();
});

test('a camera that turns on sends no report (REQ-ERR-046)', async () => {
  const track = {
    kind: 'video',
    readyState: 'live',
    stop: jest.fn(),
    getSettings: () => ({ deviceId: 'cam-a' }),
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
  getUserMedia = jest.fn(async () => ({
    getTracks: () => [track],
    getVideoTracks: () => [track],
    getAudioTracks: () => [],
  }));
  const r = renderHook(() => useRecorder('video', 900));
  act(() => r.result.current.open());
  await act(() => r.result.current.turnOn());
  await waitFor(() => expect(r.result.current.stage.at).toBe('ready'));
  await new Promise((done) => setTimeout(done, 0));
  expect(reports()).toEqual([]);
  r.unmount();
});

// Kept last: its report never gets an answer, so the reports' queue stays busy afterwards.
test('a report that gets no answer changes nothing the person sees (REQ-ERR-046)', async () => {
  global.fetch = jest.fn(
    () => new Promise<Response>(() => undefined),
  ) as unknown as typeof fetch;
  getUserMedia = refuse('NotAllowedError');
  const { result, unmount } = await turnOn();
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(result.current.stage).toEqual({
    at: 'blocked',
    problem: 'denied',
    siteBlocked: false,
  });
  unmount();
});
