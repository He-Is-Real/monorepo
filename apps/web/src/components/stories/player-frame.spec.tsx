import React, { Activity } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { reportPlayer } from '@/lib/error-reports';
import { PlayerFrame } from './player-frame';

jest.mock('@/lib/error-reports', () => ({ reportPlayer: jest.fn() }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

// A blanked player frame that stays in its hidden page (CPF1 A, CPF2 A, CPF3 A; Joel 2026-12-11
// and 12): still there 1 s after its page was hidden is reported once (`player_lingered`), and
// so is loading something again after it was blanked (`player_restored`), as Back can make it.
// Next hides a page in a React `<Activity>`; the frame leaves in React's next, lower-priority
// render. Here React runs without `act`, on its own scheduler, which these fake timers don't
// touch (installed after React loaded): between `flushSync` and an awaited real tick, the hidden
// page's frame is still in the page, exactly as on a slow phone.
const realSetTimeout = globalThis.setTimeout;
const realTick = () => new Promise((done) => realSetTimeout(done, 1));
const reported = jest.mocked(reportPlayer);

const page = (mode: 'visible' | 'hidden') => (
  <Activity mode={mode}>
    <PlayerFrame
      src="https://player.example/embed/1?token=t"
      title="Video: test"
    />
  </Activity>
);

let host: HTMLDivElement;
let root: Root;
let consoleError: jest.SpyInstance;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
  // jsdom can't navigate a frame (the blanking); its "Not implemented" notice is the only error.
  const error = console.error;
  consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes('Not implemented: navigation'))
        error(...args);
    });
  jest.useFakeTimers();
  reported.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  flushSync(() => root.render(page('visible')));
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  jest.useRealTimers();
  consoleError.mockRestore();
});

const frame = () => host.querySelector('iframe');
/** Lets React run its hidden-page render, which takes the frame out. */
async function letReactRemoveTheFrame() {
  for (let i = 0; i < 100 && frame(); i++) await realTick();
  expect(frame()).toBeNull();
}
/**
 * What the frame shows, as a browser would let the page read it (jsdom loads no frames): the blank
 * page, or a player, another site's page, which can't be read at all.
 */
function shows(el: HTMLIFrameElement, what: 'blank' | 'player') {
  Object.defineProperty(el, 'contentWindow', {
    configurable: true,
    get: () => ({
      get location() {
        if (what === 'blank') return { href: 'about:blank' };
        throw new DOMException('Blocked a frame', 'SecurityError');
      },
    }),
  });
}

it('says nothing when the hidden page’s frame leaves within 1 s', async () => {
  flushSync(() => root.render(page('hidden')));
  await letReactRemoveTheFrame();
  jest.advanceTimersByTime(5_000);
  expect(reported).not.toHaveBeenCalled();
});

it('reports a frame still in its hidden page after 1 s, once (CPF2)', () => {
  flushSync(() => root.render(page('hidden')));
  expect(frame()).not.toBeNull();
  jest.advanceTimersByTime(999);
  expect(reported).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  expect(reported.mock.calls).toEqual([['player_lingered']]);
  jest.advanceTimersByTime(5_000);
  expect(reported).toHaveBeenCalledTimes(1);
});

it('reports a blanked frame that loads a player again, once, as well as its lingering (CPF2)', () => {
  flushSync(() => root.render(page('hidden')));
  const el = frame()!;
  shows(el, 'blank');
  el.dispatchEvent(new Event('load')); // the blank page itself: not reported
  expect(reported).not.toHaveBeenCalled();
  shows(el, 'player');
  el.dispatchEvent(new Event('load'));
  el.dispatchEvent(new Event('load'));
  jest.advanceTimersByTime(1_000);
  expect(reported.mock.calls).toEqual([
    ['player_restored'],
    ['player_lingered'],
  ]);
});

it('does not take the player’s own late load, before the blank page, for a return', () => {
  flushSync(() => root.render(page('hidden')));
  const el = frame()!;
  shows(el, 'player');
  el.dispatchEvent(new Event('load')); // the player finishing just as the page was hidden
  expect(reported).not.toHaveBeenCalled();
  shows(el, 'blank');
  el.dispatchEvent(new Event('load'));
  expect(reported).not.toHaveBeenCalled();
});

it('stops watching when the page is shown again within 1 s', () => {
  flushSync(() => root.render(page('hidden')));
  const old = frame()!;
  flushSync(() => root.render(page('visible')));
  shows(old, 'blank');
  old.dispatchEvent(new Event('load'));
  shows(old, 'player');
  old.dispatchEvent(new Event('load'));
  jest.advanceTimersByTime(5_000);
  expect(reported).not.toHaveBeenCalled();
});
