import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { loadAnswered } from '@/lib/load-answered';
import { CardPlayer } from './card-player';

jest.mock('@/lib/load-answered', () => ({ loadAnswered: jest.fn() }));
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

// Pressing play moves focus into the player, once, also in development: there React's Strict Mode sets the player up twice, and the frame on the page is the second one
// (player-frame.tsx). The e2e suite runs the built site, which has no Strict Mode.
const EXPIRES = 2_000_000_000; // seconds, as Bunny's links say it
let host: HTMLDivElement;
let root: Root;
const { ResizeObserver } = globalThis;
beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue((EXPIRES - 3600) * 1000);
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom can't navigate a frame (the first one's blanking).
  const error = console.error;
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    if (!String(args[0]).includes('Not implemented: navigation'))
      error(...args);
  });
  globalThis.ResizeObserver = class {
    observe = () => undefined;
    unobserve = () => undefined;
    disconnect = () => undefined;
  };
  mockRefresh.mockClear();
  jest.mocked(loadAnswered).mockClear();
  jest.mocked(loadAnswered).mockResolvedValue({
    ok: true,
    value: { src: `https://player.example/embed/1?expires=${EXPIRES}` },
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  jest.restoreAllMocks();
  globalThis.ResizeObserver = ResizeObserver;
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;
});

const MODES = [
  ['the built site', false],
  ['development (Strict Mode)', true],
] as const;

async function press(name: string) {
  await act(async () => {
    const button = host.querySelector<HTMLButtonElement>(
      `button[aria-label="${name}"]`,
    );
    button?.focus();
    button?.click();
  });
}

/** Shows a card and presses play: its player is there and has the focus. */
async function play(strict: boolean) {
  const card = (
    <CardPlayer slug="a-story" title="A story" format="video" aspect={1}>
      picture
    </CardPlayer>
  );
  await act(async () =>
    root.render(strict ? <StrictMode>{card}</StrictMode> : card),
  );
  await press('Play A story');
  const frames = host.querySelectorAll('iframe');
  expect(frames).toHaveLength(1);
  expect(document.activeElement).toBe(frames[0]);
  return frames[0];
}

it.each(MODES)(
  'pressing play moves focus into the player, and closing it back to play: %s (REQ-BRW-030)',
  async (_, strict) => {
    await play(strict);
    await press('Close player');
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Play A story',
    );
  },
);

/** The browser's kept page comes back after the player's link has expired. */
async function comesBackExpired() {
  jest.spyOn(Date, 'now').mockReturnValue((EXPIRES + 1) * 1000);
  let give: (answer: Awaited<ReturnType<typeof loadAnswered>>) => void = () =>
    undefined;
  jest
    .mocked(loadAnswered)
    .mockReturnValue(new Promise((done) => (give = done)));
  await act(async () => {
    window.dispatchEvent(
      Object.assign(new Event('pageshow'), { persisted: true }),
    );
  });
  expect(host.querySelector('iframe')).toBeNull();
  return (answer: Parameters<typeof give>[0]) => act(async () => give(answer));
}
const NEW_LINK = `https://player.example/embed/1?expires=${EXPIRES + 21_600}`;
const newLink = {
  ok: true,
  value: { src: `${NEW_LINK}&autoplay=true` },
} as const;

// The player is taken away while a new link is asked for, then a new one is there. Nobody
// pressed anything.
describe.each(MODES)('a renewed player: %s', (_, strict) => {
  it.each([
    ['the person had moved on', true],
    ['the old player had the focus', false],
  ])('takes no focus and scrolls nothing when %s', async (_, movedOn) => {
    const old = await play(strict);
    if (movedOn) old.blur();
    const focus = jest.spyOn(HTMLElement.prototype, 'focus');
    const answer = await comesBackExpired();
    await answer(newLink);
    const renewed = host.querySelector('iframe');
    expect(renewed).not.toBeNull();
    expect(renewed).not.toBe(old);
    expect(renewed?.src).toBe(`${NEW_LINK}&autoplay=false&preload=false`);
    expect(mockRefresh).not.toHaveBeenCalled();
    // Focusing is what would scroll the page to the player.
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it('says so when the story has gone meanwhile', async () => {
    await play(strict);
    const answer = await comesBackExpired();
    await answer({ ok: true, value: 'gone' });
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(
      'This story isn’t available any more.',
    );
  });

  it('stays closed when it was closed while its new link was asked for, and pressing play again takes the focus', async () => {
    await play(strict);
    const answer = await comesBackExpired();
    await press('Close player');
    await answer(newLink);
    expect(host.querySelector('iframe')).toBeNull();
    jest.mocked(loadAnswered).mockResolvedValue(newLink);
    await press('Play A story');
    expect(host.querySelector('iframe')?.src).toBe(newLink.value.src);
    expect(document.activeElement).toBe(host.querySelector('iframe'));
  });
});

it('a link just asked for is played even when the browser’s clock is hours fast (REQ-BRW-030)', async () => {
  jest.spyOn(Date, 'now').mockReturnValue((EXPIRES + 1) * 1000);
  await play(false);
  expect(loadAnswered).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled();
});
