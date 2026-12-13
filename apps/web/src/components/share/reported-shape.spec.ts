import { act, renderHook } from '@testing-library/react';
import { ApiUserProblem, ApiUserUnavailable, NoAnswer } from '@/lib/api-user';
import type { MyStory, ShareApi } from './share-api';
import { SHAPE_READ_MS, useReportedShape } from './reported-shape';

// REQ-SHR-090: while a thumbnail waits for our video host's shape, the upload step reads the
// story again until the shape is reported. The e2e test (share-images.e2e.ts) sees the chooser
// appear; this covers how often it reads, with each read's answer and timing chosen exactly
// (Codex review of #463, round 1).

const story = (width: number | null): MyStory =>
  ({
    id: 'story_1',
    version: 3,
    status: 'editing',
    primaryFormat: 'video',
    media: [{ format: 'video', width, height: width ? 1080 : null }],
    image: null,
  }) as unknown as MyStory;

const problem = (status: number) =>
  new ApiUserProblem({ type: 'about:blank', title: 'No', status });

/** A `calls.story` whose every read waits until the test settles it. */
function heldReads() {
  const pending: {
    resolve: (s: MyStory) => void;
    reject: (e: unknown) => void;
  }[] = [];
  const story = jest.fn(
    () =>
      new Promise<MyStory>((resolve, reject) =>
        pending.push({ resolve, reject }),
      ),
  );
  return { calls: { story } as unknown as ShareApi, story, pending };
}

/** Moves the clock on and lets settled reads' answers land. */
async function wait(ms: number) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await Promise.resolve();
  });
}

async function settle(fn: () => void) {
  await act(async () => {
    fn();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('once the shape is reported, the story is read no more, though the step still waits (REQ-SHR-090)', async () => {
  const { calls, story: read, pending } = heldReads();
  const { result } = renderHook(() =>
    useReportedShape(calls, 'story_1', 0, true),
  );
  await wait(SHAPE_READ_MS);
  expect(read).toHaveBeenCalledTimes(1);
  await settle(() => pending[0].resolve(story(1920)));
  expect(result.current).toEqual({ width: 1920, height: 1080 });

  await wait(SHAPE_READ_MS * 5);
  expect(read).toHaveBeenCalledTimes(1);
});

test('a slow read is never overlapped: the next one starts only after it answers (REQ-SHR-090)', async () => {
  const { calls, story: read, pending } = heldReads();
  renderHook(() => useReportedShape(calls, 'story_1', 0, true));
  await wait(SHAPE_READ_MS);
  expect(read).toHaveBeenCalledTimes(1);
  // The answer takes far longer than the gap between reads (api-user's timeout is 30 s).
  await wait(SHAPE_READ_MS * 2.5);
  expect(read).toHaveBeenCalledTimes(1);

  await settle(() => pending[0].resolve(story(null)));
  await wait(SHAPE_READ_MS - 1);
  expect(read).toHaveBeenCalledTimes(1);
  await wait(1);
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([
  ['no answer', () => new NoAnswer('offline')],
  ['an unreadable answer', () => new ApiUserUnavailable('bad json')],
  ['a 500', () => problem(500)],
  ['a 503', () => problem(503)],
])(
  'after %s the story is read again at the next turn (REQ-SHR-090)',
  async (_, error) => {
    const { calls, story: read, pending } = heldReads();
    renderHook(() => useReportedShape(calls, 'story_1', 0, true));
    await wait(SHAPE_READ_MS);
    await settle(() => pending[0].reject(error()));
    await wait(SHAPE_READ_MS);
    expect(read).toHaveBeenCalledTimes(2);
  },
);

test.each([[404], [403], [401], [410]])(
  'after a %d the story is read no more (REQ-SHR-090)',
  async (status) => {
    const { calls, story: read, pending } = heldReads();
    renderHook(() => useReportedShape(calls, 'story_1', 0, true));
    await wait(SHAPE_READ_MS);
    await settle(() => pending[0].reject(problem(status)));
    await wait(SHAPE_READ_MS * 5);
    expect(read).toHaveBeenCalledTimes(1);
  },
);
