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

/**
 * The share page's recorder (Joel, 2026-12-10, BR3): the camera's picture on the media black,
 * the timer over its top edge, a note and the buttons over its bottom edge, in white
 * (`on-media`) on a veil. On a phone it fills the screen while it shows; from 640 px it is a 16:9
 * box in the page with rounded corners. Pages put a `<video>` (or for sound alone a picture) in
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
  return (
    <section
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
