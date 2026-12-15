'use client';

import {
  createContext,
  type CSSProperties,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useRouter } from 'next/navigation';
import { Text } from '@heisreal/web-ui';
import { ErrorReference } from '@/components/errors/error-reference';
import { loadAnswered } from '@/lib/load-answered';
import { problemText } from '@/lib/try-again-later';
import { PLAYER_ALLOW, PLAYER_MIN_HEIGHT, playerSrc } from './story-media';
import { PlayerFrame } from './player-frame';

// A video or audio card's media area (story-card.tsx): pressing it plays the story in place, in
// Bunny's player, in the same box (the masonry's measured spans stay right). The player link is signed
// on demand by web's `GET /card-player` (app/card-player/route.ts; cards never carry one). A call
// with no answer says so, with its reference; the database restarting also shows the countdown at
// the bottom of the screen (lib/load-answered.ts). Playback starts from that press, never
// on its own. One card plays at a time, on the whole page. Without JavaScript the area is a
// plain link to the story, like the rest of the card.

// The card playing now, page-wide (home's and browse's cards share it).
let playing: string | null = null;
const listeners = new Set<() => void>();
function setPlaying(id: string | null) {
  playing = id;
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const noSubscribe = () => () => undefined;

type State =
  | { status: 'idle' | 'loading' }
  | { status: 'playing'; src: string }
  | { status: 'error'; reason: 'gone' }
  | {
      status: 'error';
      reason: 'unavailable';
      /** No answer at all (offline, too slow). */
      noAnswer: boolean;
      /** The failed call's reference. */
      reference: string;
    };

const GONE = 'This story isn’t available any more.';

/** What a card says when its player link couldn't be had. */
const messageOf = (failed: Extract<State, { status: 'error' }>) =>
  failed.reason === 'gone' ? GONE : problemText(failed.noAnswer);

/** The address of a card's player link (app/card-player/route.ts). */
const cardPlayerHref = (slug: string) =>
  `/card-player?${new URLSearchParams({ slug })}`;

/** Asks for a card's player link: its player's state with the new link, or why there is none. */
async function askForLink(slug: string): Promise<State> {
  const result = await loadAnswered<{ src: string } | 'gone'>(
    cardPlayerHref(slug),
    (body) => {
      const src = (body as { src?: unknown } | null)?.src;
      return typeof src === 'string' ? { src } : undefined;
    },
    { status: (status) => (status === 404 ? 'gone' : undefined) },
  );
  if (!result.ok)
    return {
      status: 'error',
      reason: 'unavailable',
      noAnswer: result.noAnswer,
      reference: result.reference,
    };
  if (result.value === 'gone') return { status: 'error', reason: 'gone' };
  return { status: 'playing', src: result.value.src };
}

/**
 * A list that starts again each time its page is read (browse's): a card whose player link has
 * expired has the page read again, which closes its player, rather than asking for a new link.
 */
export const RestartingList = createContext(false);

export function CardPlayer({
  slug,
  title,
  format,
  aspect,
  children,
}: {
  slug: string;
  title: string;
  format: 'video' | 'audio';
  /** The media box's aspect ratio: the player fills the same box. */
  aspect: number;
  /** The thumbnail or placeholder, with its play badge. */
  children: ReactNode;
}) {
  const id = useId();
  // False on the server and while hydrating: the no-JavaScript link until then.
  const hydrated = useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
  const active = useSyncExternalStore(
    subscribe,
    () => playing === id,
    () => false,
  );
  const [state, setState] = useState<State>({ status: 'idle' });
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  /** The player about to show answers a press, so it takes the focus. */
  const pressed = useRef(false);
  const router = useRouter();
  const listRestarts = useContext(RestartingList);
  const shown = active && state.status === 'playing' ? state.src : null;

  async function play() {
    if (state.status === 'loading') return;
    setPlaying(id);
    setState({ status: 'loading' });
    const answer = await askForLink(slug);
    pressed.current = true;
    setState(answer);
  }

  /**
   * The player's link expired while the browser kept the page: a new one in its place, unstarted,
   * since nobody pressed play again (REQ-BRW-030). Nothing if it was closed or pressed meanwhile.
   */
  async function askAgain() {
    const answer = await askForLink(slug);
    const next: State =
      answer.status === 'playing'
        ? { ...answer, src: playerSrc(answer.src) ?? answer.src }
        : answer;
    setState((now) => (now === state ? next : now));
  }

  const renew = () => (listRestarts ? router.refresh() : askAgain());

  function stop() {
    returnFocus.current = true;
    if (playing === id) setPlaying(null);
    setState({ status: 'idle' });
  }

  // Into the player once it's there, if a press asked for it; back to the play button once it's
  // closed.
  useEffect(() => {
    if (shown) {
      if (pressed.current) frame.current?.focus();
      pressed.current = false;
    } else if (returnFocus.current) {
      returnFocus.current = false;
      button.current?.focus();
    }
  }, [shown]);

  // In development, React's Strict Mode sets the player up twice, and its second frame takes the
  // place of the first, focused one in the same commit: the focus goes with it. A player renewed
  // later (its link had expired) comes back after a commit with no frame: that is no answer to a
  // press, so it leaves the person's focus and scroll alone. React detaches a frame before taking
  // it off the page, so it still has its focus when this is told.
  const passFocusOn = useRef(false);
  const holdFrame = useCallback((el: HTMLIFrameElement | null) => {
    if (el && passFocusOn.current) el.focus();
    passFocusOn.current =
      !el && !!frame.current && document.activeElement === frame.current;
    // A commit runs to its end before any microtask.
    if (passFocusOn.current)
      queueMicrotask(() => {
        passFocusOn.current = false;
      });
    frame.current = el;
  }, []);

  // Escape closes the player while focus is in this card (not inside the player's own frame:
  // its keys stay there). Closing is the only way out besides another card.
  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      const card = box.current?.closest('article');
      if (e.key === 'Escape' && card?.contains(document.activeElement)) stop();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  // Hidden while playing (story-view's Related cards are display: none below 1024 px, so a
  // tablet rotating would leave the player playing out of sight with no way to close it): stop
  // it. A box that is no longer rendered has no client rects.
  useEffect(() => {
    const el = box.current;
    if (!shown || !el) return;
    const observer = new ResizeObserver(() => {
      if (el.getClientRects().length > 0) return;
      if (playing === id) setPlaying(null);
      setState({ status: 'idle' });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown, id]);

  // Unmounting (a new list) stops it for good.
  useEffect(
    () => () => {
      if (playing === id) setPlaying(null);
    },
    [id],
  );

  const kind = format === 'video' ? 'Video' : 'Audio';
  const style: CSSProperties = { aspectRatio: String(aspect) };
  const boxClass = 'relative w-full shrink-0 overflow-hidden';

  if (!hydrated)
    return (
      <div
        data-card-media=""
        className={`${boxClass} bg-surface`}
        style={style}
      >
        <a
          href={`/stories/${slug}`}
          tabIndex={-1}
          aria-hidden="true"
          className="block h-full w-full"
        >
          {children}
        </a>
      </div>
    );

  // Playing: never shorter than the player's controls need (a 2:1 box on a phone is 144 px).
  // The box grows once, when the player opens; browse's masonry re-measures the card.
  if (shown)
    return (
      <div
        ref={box}
        data-card-media=""
        data-card-playing=""
        className={`${boxClass} bg-media`}
        style={{ ...style, minHeight: PLAYER_MIN_HEIGHT, minWidth: 0 }}
      >
        <button
          type="button"
          onClick={stop}
          aria-label="Close player"
          // eslint-disable-next-line @heisreal/web-ui/no-text-look -- the player's close button over the video (a media control's look)
          className="absolute top-2 right-2 z-10 flex size-11 items-center justify-center rounded-full border border-on-media/20 bg-media/60 text-on-media backdrop-blur-sm hover:bg-media/80"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-5 fill-none stroke-current"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        <PlayerFrame
          ref={holdFrame}
          renew={renew}
          src={shown}
          title={`${kind}: ${title}`}
          allow={`autoplay; ${PLAYER_ALLOW}`}
          allowFullScreen
          className="absolute inset-0 block h-full w-full border-0"
        />
      </div>
    );

  // Shown while this card is the one last pressed.
  const failed = active && state.status === 'error' ? state : null;
  const error = failed && messageOf(failed);
  return (
    <div
      ref={box}
      data-card-media=""
      className={`${boxClass} bg-surface`}
      style={style}
    >
      <button
        ref={button}
        type="button"
        onClick={() => void play()}
        aria-label={`Play ${title}`}
        aria-busy={state.status === 'loading'}
        aria-describedby={error ? `${id}-error` : undefined}
        className="group/play block h-full w-full cursor-pointer outline-none focus-visible:outline-none"
      >
        {children}
        {/* A quiet scrim says “this plays” on hover and keyboard focus. */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-media/0 transition-colors group-hover/play:bg-media/15 group-focus-visible/play:bg-media/15 motion-reduce:transition-none"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-t-2xl ring-ring ring-inset group-focus-visible/play:ring-[3px]"
        />
        {state.status === 'loading' && (
          <span
            aria-hidden="true"
            className="absolute right-3 bottom-3 size-11 animate-spin rounded-full border-2 border-on-media/25 border-t-on-media motion-reduce:animate-none"
          />
        )}
      </button>
      {/* Always present, so screen readers hear the message when it appears. Drawn on the
          media overlay, not as a Notice: it sits on top of the story's picture (libs/web-ui
          README, Notice). */}
      <Text
        id={`${id}-error`}
        role="status"
        size="small"
        tone={error ? 'media' : 'inherit'}
        className={
          error
            ? 'pointer-events-none absolute inset-x-3 top-3 rounded-lg bg-media/75 px-3 py-2 backdrop-blur-sm'
            : 'sr-only'
        }
      >
        {error}
        {failed?.reason === 'unavailable' && (
          <ErrorReference
            as="span"
            copy={false}
            reference={failed.reference}
            className="mt-1 block"
          />
        )}
      </Text>
    </div>
  );
}
