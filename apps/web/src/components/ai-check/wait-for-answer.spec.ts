/** @jest-environment jsdom */
import { GIVE_UP_MS, LOOK_AGAIN_MS, waitForAnswer } from './wait-for-answer';

const show = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('waitForAnswer', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    show('visible');
  });
  afterEach(() => jest.useRealTimers());

  it('looks until there is an answer', async () => {
    const look = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('a blip'))
      .mockResolvedValue('made');
    const answer = waitForAnswer(look, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(3 * LOOK_AGAIN_MS);
    await expect(answer).resolves.toBe('made');
    expect(look).toHaveBeenCalledTimes(3);
  });

  it('gives up after 10 minutes', async () => {
    const answer = waitForAnswer(
      () => Promise.resolve(null),
      new AbortController().signal,
    );
    await jest.advanceTimersByTimeAsync(GIVE_UP_MS + LOOK_AGAIN_MS);
    await expect(answer).resolves.toBeNull();
  });

  it('asks nothing while the page is hidden, and looks once more however long that was', async () => {
    const look = jest.fn().mockResolvedValue('made');
    show('hidden');
    const answer = waitForAnswer(look, new AbortController().signal);
    await jest.advanceTimersByTimeAsync(2 * GIVE_UP_MS);
    expect(look).not.toHaveBeenCalled();
    show('visible');
    await expect(answer).resolves.toBe('made');
  });

  it('stops when told to, and throws after three failures together', async () => {
    const stop = new AbortController();
    const look = jest.fn().mockRejectedValue(new Error('down'));
    const stopped = waitForAnswer(look, stop.signal);
    stop.abort();
    await expect(stopped).resolves.toBeNull();
    expect(look).not.toHaveBeenCalled();
    const failed = expect(
      waitForAnswer(look, new AbortController().signal),
    ).rejects.toThrow('down');
    await jest.advanceTimersByTimeAsync(3 * LOOK_AGAIN_MS);
    await failed;
    expect(look).toHaveBeenCalledTimes(3);
  });
});
