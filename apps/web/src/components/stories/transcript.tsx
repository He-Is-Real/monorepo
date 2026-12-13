'use client';

import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  Button,
  Heading,
  Icon,
  Quiet,
  ScrollBox,
  Text,
} from '@heisreal/web-ui';
import type { TranscriptParagraph } from '@/lib/public-stories';
import { PlayerJsClient } from '@/lib/player-js';
import { PlayerFrameListener } from './player-frame';

/** A paragraph's start as people read it: `m:ss`, or `h:mm:ss` from an hour. */
export function transcriptTime(ms: number): string {
  const total = Math.floor(ms / 1000);
  const s = String(total % 60).padStart(2, '0');
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

interface Shared {
  open: boolean;
  setOpen: (open: boolean) => void;
  panelId: string;
  button: RefObject<HTMLButtonElement | null>;
}

const TranscriptContext = createContext<Shared | null>(null);

/**
 * When the page wraps: from 1024 px the open panel sits beside the player (mockup 7), the
 * player and the toolbar in the first column, the panel in the second, as tall as the player.
 * The two columns break out of the article's 800 px band to the site's 1200 px (never closer
 * than 2 rem to the window's edges), so the player keeps a useful size. Below 1024 px, and while
 * closed, it is the one column it always was, the panel under the toolbar.
 */
const BESIDE =
  'lg:mx-[calc((100%_-_min(var(--container-site),_100vw_-_4rem))_/_2)] lg:grid lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start lg:gap-x-4';

/**
 * A story's transcript beside or under its player (REQ-TRN-014; TC1, mockups 2 and 7): closed
 * at first, opened by `TranscriptButton` in `toolbar`. Each paragraph's time plays the story
 * from there; once the player has started, the paragraph playing now is shaded and kept in view
 * in its box. It talks to the player in `media` (PlayerFrame) with Player.js messages. It starts
 * with a line saying it was made automatically from the `format`'s video or recording
 * (REQ-TRN-020).
 */
export function StoryTranscript({
  paragraphs,
  format,
  media,
  toolbar,
}: {
  paragraphs: TranscriptParagraph[];
  format: 'video' | 'audio';
  media: ReactNode;
  toolbar: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // The player's time in milliseconds; null until it has played (its first `timeupdate`).
  const [nowMs, setNowMs] = useState<number | null>(null);
  const [client] = useState(
    () => new PlayerJsClient((seconds) => setNowMs(seconds * 1000)),
  );
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    window.addEventListener('message', client.handleMessage);
    return () => {
      window.removeEventListener('message', client.handleMessage);
      client.attach(null);
    };
  }, [client]);
  // A new frame (its page shown again) starts unplayed: nothing shaded until it plays.
  const onFrame = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (client.attach(frame)) setNowMs(null);
    },
    [client],
  );

  return (
    <PlayerFrameListener value={onFrame}>
      <TranscriptContext value={{ open, setOpen, panelId, button }}>
        <div className={open ? BESIDE : undefined}>
          <div className="min-w-0 lg:col-start-1">{media}</div>
          <div className="min-w-0 lg:col-start-1">{toolbar}</div>
          <TranscriptPanel
            paragraphs={paragraphs}
            format={format}
            nowMs={nowMs}
            playFrom={(ms) => client.playFrom(ms / 1000)}
          />
        </div>
      </TranscriptContext>
    </PlayerFrameListener>
  );
}

/** The "Transcript" button beside Share: opens and closes the transcript. */
export function TranscriptButton() {
  const shared = useContext(TranscriptContext);
  if (!shared) return null;
  const { open, setOpen, panelId, button } = shared;
  return (
    <Button
      ref={button}
      type="button"
      variant="outline"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={() => setOpen(!open)}
    >
      Transcript
    </Button>
  );
}

/** The index of the paragraph playing at `nowMs`: the last that starts at or before it. */
function playingIndex(paragraphs: TranscriptParagraph[], nowMs: number | null) {
  if (nowMs === null) return -1;
  return paragraphs.findLastIndex((p) => p.startMs <= nowMs);
}

function TranscriptPanel({
  paragraphs,
  format,
  nowMs,
  playFrom,
}: {
  paragraphs: TranscriptParagraph[];
  format: 'video' | 'audio';
  nowMs: number | null;
  playFrom: (ms: number) => void;
}) {
  const { open, setOpen, panelId, button } = useContext(
    TranscriptContext,
  ) as Shared;
  const panel = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const headingId = useId();
  const current = playingIndex(paragraphs, nowMs);

  // Closed, the paragraphs are still in the page's HTML (search engines read them): `hidden`,
  // which the server sends, becomes `hidden="until-found"` once the page runs, so the browser's
  // find-in-page finds the words and opens the transcript (`beforematch`). React writes only a
  // boolean `hidden`, so the value is set here. Browsers without it treat it as plain `hidden`.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    if (!open) el.setAttribute('hidden', 'until-found');
    const found = () => setOpen(true);
    el.addEventListener('beforematch', found);
    return () => el.removeEventListener('beforematch', found);
  }, [open, setOpen]);

  // While it plays, the box scrolls to keep the shaded paragraph in view (its own scroll only,
  // never the page's).
  useEffect(() => {
    const el = box.current;
    if (!open || current < 0 || !el) return;
    const row = el.querySelector<HTMLElement>(`[data-index="${current}"]`);
    if (!row) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({
      top: Math.max(0, row.offsetTop - 8),
      behavior: calm ? 'auto' : 'smooth',
    });
  }, [current, open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  return (
    <div
      ref={panel}
      id={panelId}
      data-transcript=""
      hidden={!open}
      className={`lg:relative lg:col-start-2 lg:row-start-1 lg:self-stretch ${open ? 'mt-4 lg:mt-0' : ''}`}
    >
      <section
        aria-labelledby={headingId}
        className="flex flex-col gap-2 lg:absolute lg:inset-0"
      >
        <div className="flex items-center justify-between gap-2">
          <Heading level={2} size="sub" id={headingId}>
            Transcript
          </Heading>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close the transcript"
            onClick={close}
          >
            <Icon name="close" />
          </Button>
        </div>
        <ScrollBox
          ref={box}
          label="The transcript’s paragraphs"
          className="relative lg:max-h-none lg:min-h-0 lg:flex-1"
        >
          <Quiet as="p" className="mb-2">
            {`Made automatically from the ${format === 'audio' ? 'recording' : 'video'}. It may contain mistakes.`}
          </Quiet>
          <ol className="grid grid-cols-[auto_minmax(0,1fr)] gap-y-1">
            {paragraphs.map((p, i) => (
              <li
                key={p.startMs}
                data-index={i}
                aria-current={i === current ? 'true' : undefined}
                className="col-span-2 grid grid-cols-subgrid items-start gap-x-2 rounded-md pr-2 aria-[current=true]:bg-accent"
              >
                <Button
                  type="button"
                  variant="link"
                  aria-label={`Play from ${transcriptTime(p.startMs)}`}
                  onClick={() => playFrom(p.startMs)}
                  className="h-11 px-2 tabular-nums"
                >
                  {transcriptTime(p.startMs)}
                </Button>
                <Text className="py-2.5">{p.text}</Text>
              </li>
            ))}
          </ol>
        </ScrollBox>
      </section>
    </div>
  );
}
