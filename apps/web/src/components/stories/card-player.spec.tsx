import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { loadAnswered } from '@/lib/load-answered';
import { CardPlayer } from './card-player';

jest.mock('@/lib/load-answered', () => ({ loadAnswered: jest.fn() }));
jest.mock('next/navigation', () => ({ useRouter: () => ({}) }));

// Pressing play moves focus into the player, also in development: there React's
// Strict Mode sets the player up twice, and the frame on the page is the second one
// (player-frame.tsx). The e2e suite runs the built site, which has no Strict Mode.
let host: HTMLDivElement;
let root: Root;
let consoleError: jest.SpyInstance;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom can't navigate a frame (the first one's blanking).
  const error = console.error;
  consoleError = jest
    .spyOn(console, 'error')
    .mockImplementation((...args: unknown[]) => {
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
    value: { src: 'https://player.example/embed/1' },
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  consoleError.mockRestore();
});

it.each([
  ['the built site', false],
  ['development (Strict Mode)', true],
])(
  'pressing play moves focus into the player, and closing it back to play: %s (REQ-BRW-030)',
  async (_, strict) => {
    const card = (
      <CardPlayer slug="a-story" title="A story" format="video" aspect={1}>
        picture
      </CardPlayer>
    );
    await act(async () =>
      root.render(strict ? <StrictMode>{card}</StrictMode> : card),
    );
    const press = (name: string) =>
      act(async () => {
        const button = host.querySelector<HTMLButtonElement>(
          `button[aria-label="${name}"]`,
        );
        button?.focus();
        button?.click();
      });
    await press('Play A story');
    const frames = host.querySelectorAll('iframe');
    expect(frames).toHaveLength(1);
    expect(document.activeElement).toBe(frames[0]);
    await press('Close player');
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Play A story',
    );
  },
);
