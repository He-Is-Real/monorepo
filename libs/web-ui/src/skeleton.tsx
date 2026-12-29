import * as React from 'react';
import { cn } from './cn';

/**
 * One grey shape standing in for something still loading (a line of words, a picture, a tag), with
 * a light band passing over it. The band is left out for a reader who asked for less motion.
 * It says and takes nothing (`aria-hidden`): the page tells screen readers in words what is
 * loading. Pass its size and place, and its corners when they differ from a line of words'.
 */
function Skeleton({
  className,
  ...props
}: Omit<React.ComponentProps<'div'>, 'children'>) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn(
        "relative overflow-hidden rounded-sm bg-surface motion-safe:after:absolute motion-safe:after:inset-0 motion-safe:after:animate-shine motion-safe:after:bg-linear-to-r motion-safe:after:from-transparent motion-safe:after:via-card/75 motion-safe:after:to-transparent motion-safe:after:content-[''] dark:motion-safe:after:via-foreground/8",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
