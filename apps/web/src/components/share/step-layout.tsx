import {
  buttonVariants,
  cn,
  FieldHint,
  headingVariants,
} from '@heisreal/web-ui';
import { TITLE_MAX } from './share-api';
import type { HeadingRef } from './share-steps';

// The library's button looks, on plain buttons and links; their words wrap at large
// text sizes rather than widening the page.
export const primary = buttonVariants({ wrap: true });
export const secondary = buttonVariants({ variant: 'outline', wrap: true });

/** A step's heading: it takes focus when the step opens (share-flow.tsx). */
export function StepHeading({
  heading,
  children,
}: {
  heading: HeadingRef;
  children: React.ReactNode;
}) {
  return (
    <h2
      ref={heading}
      tabIndex={-1}
      className={cn(
        'mb-4 scroll-mt-4 outline-none',
        headingVariants({ size: 'section' }),
      )}
    >
      {children}
    </h2>
  );
}

/** A step's buttons, stacked on phones. */
export function Actions({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
      {children}
    </div>
  );
}

/**
 * The title's character counter, the same look as the story text's (Joel, 2026-11-28). It
 * counts what the field's maxLength counts (UTF-16 units), so it never shows room the field will
 * not accept. An emoji counts as 2 here although the database counts it as 1: such a title only
 * stops a little early, it is never refused.
 */
export function TitleCount({ title }: { title: string }) {
  return (
    <FieldHint className="mt-1">
      {title.length} / {TITLE_MAX} characters.
    </FieldHint>
  );
}
