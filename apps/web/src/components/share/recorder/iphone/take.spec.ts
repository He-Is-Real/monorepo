import { startTake, type TakeEnd } from './take';

/**
 * A recorder that stopped by itself (the camera taken away on an iPhone) is given 3 seconds to
 * hand over its last piece. Asking it to stop again meanwhile must not start more waits: one
 * wait, cleared once the take ends. The recorder is a stand-in: jsdom has none, and this is
 * the timer's own logic, which the Chromium e2e tests can't see.
 */

class FakeRecorder {
  state: RecordingState = 'recording';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
  }
}

let recorder: FakeRecorder;

beforeEach(() => {
  jest.useFakeTimers();
  (globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder =
    class extends FakeRecorder {
      constructor() {
        super();
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        recorder = this;
      }
    };
});

afterEach(() => {
  jest.useRealTimers();
});

const stream = {
  getVideoTracks: () => [{}],
} as unknown as MediaStream;
const format = { mimeType: 'video/mp4', contentType: 'video/mp4' } as never;

test('stop asked again and again of a recorder that stopped by itself waits once, and the wait goes when the take ends (REQ-SHR-157)', () => {
  const ends: TakeEnd[] = [];
  const take = startTake(stream, format, 'r.mp4', (e) => ends.push(e));
  expect(take).not.toBeNull();
  recorder.ondataavailable?.({ data: new Blob(['x']) });
  // The camera taken away: the recorder is inactive without its `stop` yet.
  recorder.state = 'inactive';
  take?.stop();
  take?.stop();
  take?.stop();
  expect(jest.getTimerCount()).toBe(1);
  // Its `stop` comes: the take ends with what it had, and nothing waits on.
  recorder.onstop?.();
  expect(ends).toHaveLength(1);
  expect(jest.getTimerCount()).toBe(0);
});

test('a recorder whose `stop` never comes ends the take once, after the wait (REQ-SHR-157)', () => {
  const ends: TakeEnd[] = [];
  const take = startTake(stream, format, 'r.mp4', (e) => ends.push(e));
  recorder.ondataavailable?.({ data: new Blob(['x']) });
  recorder.state = 'inactive';
  take?.stop();
  take?.stop();
  jest.advanceTimersByTime(3000);
  expect(ends).toHaveLength(1);
  expect('file' in ends[0]).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});
