import * as React from 'react';
import { cva } from 'class-variance-authority';
import { cn } from './cn';

/**
 * A button on the camera frame (over the media black): `main` is white with black words (Record,
 * Stop, Use and upload this file), `quiet` an outline in white (Pause, Flip, Back). 44 px tall, the site's focus
 * ring, an `Icon` before the words.
 */
export const cameraButtonVariants = cva(
  'inline-flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md px-5 text-sm font-semibold whitespace-nowrap transition-colors disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-5',
  {
    variants: {
      kind: {
        main: 'bg-on-media text-media hover:bg-on-media/85',
        quiet:
          'border border-on-media/70 bg-media/40 text-on-media hover:bg-on-media/15',
      },
    },
    defaultVariants: { kind: 'quiet' },
  },
);

export interface CameraFrameProps {
  /** The camera's picture (a `<video>` filling the frame), or for sound alone what stands for it. */
  children: React.ReactNode;
  /** Along the top, over the picture: the timer and time left. */
  top?: React.ReactNode;
  /** A line over the picture just above the buttons ("1 minute left."). */
  note?: React.ReactNode;
  /** The buttons along the bottom. */
  controls: React.ReactNode;
  /**
   * On a phone (under 640 px) the frame fills the screen, inside its safe areas (Joel, BR3: only
   * the camera, the timer and the buttons while recording). Off for sound alone.
   */
  fill?: boolean;
  /** Names the frame for screen readers ("Camera"). */
  label: string;
  className?: string;
}

/** Notices shown over a full-screen frame mark themselves with this, so they and their controls stay reachable. */
export const OVER_CAMERA_FRAME = 'data-over-camera-frame';

/** Whether something is in the top layer: an open modal `<dialog>`, a full-screen element or an open popover. */
function topLayerOpen(): boolean {
  for (const selector of [':modal', ':popover-open', 'dialog[open]'])
    try {
      if (document.querySelector(selector)) return true;
    } catch {
      // A browser that doesn't know the selector has nothing open of that kind.
    }
  return false;
}

/**
 * Makes everything outside `frame` inert (out of the keyboard's and screen readers' reach): the
 * siblings of the frame and of each of its ancestors up to `<body>`. Leaves alone what was
 * already inert and what is marked `OVER_CAMERA_FRAME`. If focus was in what it made inert, it
 * moves to the frame's first control. Returns the undo.
 */
function inertOutside(frame: HTMLElement): () => void {
  const made: HTMLElement[] = [];
  const focused = document.activeElement;
  for (
    let node: HTMLElement = frame;
    node.parentElement && node !== document.body;
    node = node.parentElement
  ) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (
        sibling === node ||
        !(sibling instanceof HTMLElement) ||
        sibling.hasAttribute('inert') ||
        sibling.hasAttribute(OVER_CAMERA_FRAME) ||
        ['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'META'].includes(
          sibling.tagName,
        )
      )
        continue;
      sibling.setAttribute('inert', '');
      made.push(sibling);
    }
  }
  if (focused && made.some((el) => el.contains(focused)))
    frame
      .querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      ?.focus();
  return () => {
    for (const el of made) el.removeAttribute('inert');
  };
}

/**
 * One owner of the page's inert state for every full-screen frame (Codex, #473 round 1). The
 * newest frame wanting it is the one kept live; the page comes back only when the last frame
 * lets go. While anything is in the top layer (a modal dialog such as the leave question, a
 * full-screen element, a popover) nothing is made inert: the browser already keeps focus in a
 * modal, and making it or its ancestors inert would leave it open with nothing pressable.
 * Checked again whenever a dialog opens or closes or one comes or goes (seen as changes to the
 * page), and whenever a popover opens or closes (`toggle`) or full screen starts or ends
 * (`fullscreenchange`), which change nothing on the page. When a modal dialog opening frees the
 * page, focus moves into it if it isn't there already: its own first focus may have found it
 * inert.
 */
const frames: HTMLElement[] = [];
let undo: (() => void) | null = null;
let stopWatching: (() => void) | null = null;

function refresh() {
  undo?.();
  undo = null;
  const top = frames.at(-1);
  if (top && !topLayerOpen()) undo = inertOutside(top);
}

/**
 * The modal dialog to focus (opened with `showModal`, as the library's Dialog does). A dialog
 * opened without being modal leaves focus where the person put it.
 */
function modalDialog(): HTMLElement | null {
  try {
    return document.querySelector<HTMLElement>('dialog:modal');
  } catch {
    // A browser that doesn't know `:modal` has no modal dialog to find this way.
    return null;
  }
}

/** Focus into the dialog as it opens: its autofocus control, or else its first focusable one. */
function focusInto(dialog: HTMLElement) {
  if (dialog.contains(document.activeElement)) return;
  const target =
    dialog.querySelector<HTMLElement>('[autofocus]') ??
    dialog.querySelector<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
  target?.focus();
}

function watchTopLayer(): () => void {
  let held = topLayerOpen();
  const check = () => {
    const now = topLayerOpen();
    if (now === held) return;
    held = now;
    const wasInert = undo !== null;
    refresh();
    if (now && wasInert) {
      const dialog = modalDialog();
      if (dialog) focusInto(dialog);
    }
  };
  const observer =
    typeof MutationObserver === 'function' ? new MutationObserver(check) : null;
  observer?.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['open', 'popover'],
  });
  document.addEventListener('toggle', check, true);
  document.addEventListener('fullscreenchange', check);
  return () => {
    observer?.disconnect();
    document.removeEventListener('toggle', check, true);
    document.removeEventListener('fullscreenchange', check);
  };
}

function claimFullScreen(frame: HTMLElement): () => void {
  frames.push(frame);
  stopWatching ??= watchTopLayer();
  refresh();
  return () => {
    const at = frames.lastIndexOf(frame);
    if (at !== -1) frames.splice(at, 1);
    refresh();
    if (frames.length === 0) {
      stopWatching?.();
      stopWatching = null;
    }
  };
}

/**
 * While the frame fills a phone's screen, everything else on the page is inert, so Tab, Shift+Tab
 * and a screen reader stay in the frame instead of reaching the controls it covers (REQ-LOOK-051:
 * WCAG 2.2 focus order and focus not obscured). Undone when the frame stops filling the screen
 * (wider than 640 px, `fill` off) or goes. Inert, not a modal dialog, so nothing about how the
 * frame shows changes.
 */
function useInertOutside(
  frame: React.RefObject<HTMLElement | null>,
  fill: boolean,
) {
  React.useEffect(() => {
    const el = frame.current;
    if (!fill || !el || typeof window.matchMedia !== 'function') return;
    // Tailwind's `sm` (40rem): from there the frame is a box in the page.
    const wide = window.matchMedia('(min-width: 40rem)');
    let release: (() => void) | null = null;
    const apply = () => {
      release?.();
      release = wide.matches ? null : claimFullScreen(el);
    };
    apply();
    wide.addEventListener('change', apply);
    return () => {
      wide.removeEventListener('change', apply);
      release?.();
    };
  }, [frame, fill]);
}

/**
 * The share page's recorder (Joel, 2026-12-10, BR3): the camera's picture on the media black,
 * the timer over its top edge, a note and the buttons over its bottom edge, in white
 * (`on-media`) on a veil. On a phone it fills the screen while it shows; from 640 px it is a 16:9
 * box in the page with rounded corners. While it fills the screen, the rest of the page is inert.
 * Pages put a `<video>` (or for sound alone a picture) in
 * it and pass layout only.
 */
export function CameraFrame({
  children,
  top,
  note,
  controls,
  fill = true,
  label,
  className,
}: CameraFrameProps) {
  const ref = React.useRef<HTMLElement>(null);
  useInertOutside(ref, fill);
  return (
    <section
      ref={ref}
      aria-label={label}
      data-camera-frame=""
      className={cn(
        'flex flex-col overflow-hidden bg-media text-on-media',
        fill
          ? 'fixed inset-0 z-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] sm:relative sm:inset-auto sm:z-auto sm:rounded-xl sm:p-0'
          : 'relative rounded-xl',
        className,
      )}
    >
      <div
        className={cn(
          'relative min-h-0 flex-1',
          fill ? 'sm:aspect-video sm:flex-none' : 'min-h-48',
        )}
      >
        <div className="absolute inset-0 flex items-center justify-center [&>video]:size-full [&>video]:object-cover">
          {children}
        </div>
        {top && (
          <div className="absolute inset-x-0 top-0 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-media/70 to-transparent px-4 py-3 text-sm font-semibold tabular-nums">
            {top}
          </div>
        )}
      </div>
      <div className="flex flex-col gap-3 bg-media px-4 py-4">
        {note && <div className="text-center text-sm">{note}</div>}
        <div className="flex flex-wrap items-center justify-center gap-3">
          {controls}
        </div>
      </div>
    </section>
  );
}
