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
beforeEach(() => {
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

// The browser's kept page comes back after the player's link has expired: the player is taken
// away while the page is read again, then a new one is there. Nobody pressed anything.
describe.each(MODES)('a renewed player: %s', (_, strict) => {
  it.each([
    ['the person had moved on', true],
    ['the old player had the focus', false],
  ])('takes no focus and scrolls nothing when %s', async (_, movedOn) => {
    const old = await play(strict);
    if (movedOn) old.blur();
    const focus = jest.spyOn(HTMLElement.prototype, 'focus');
    jest.spyOn(Date, 'now').mockReturnValue((EXPIRES + 1) * 1000);
    let read: () => void = () => undefined;
    mockRefresh.mockReturnValue(new Promise<void>((done) => (read = done)));

    await act(async () => {
      window.dispatchEvent(
        Object.assign(new Event('pageshow'), { persisted: true }),
      );
    });
    expect(host.querySelector('iframe')).toBeNull();
    await act(async () => read());
    const renewed = host.querySelector('iframe');
    expect(renewed).not.toBeNull();
    expect(renewed).not.toBe(old);
    // Focusing is what would scroll the page to the player.
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });
});
