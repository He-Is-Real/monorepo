import {
  buttonVariants,
  cn,
  FieldHint,
  headingVariants,
  Text,
} from '@heisreal/web-ui';
import { TITLE_MAX, titleLength } from './share-api';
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

/** Under a story's body once it is longer than an Admin's lowered limit; nothing until then. */
export function OverBodyLimit({ body, max }: { body: string; max: number }) {
  // The maximum counts the whole text, as the database does.
  if ([...body].length <= max) return null;
  return (
    <Text role="alert" size="small" tone="danger" className="mt-1">
      This is over the current limit of {max.toLocaleString('en-GB')}{' '}
      characters. Shorten it before you submit; your shorter versions are saved
      as you go.
    </Text>
  );
}

/**
 * The title's character counter, the same look as the story text's (Joel, 2026-11-28). It
 * counts as the field (clipTitle), api-user and the database do: an emoji is one character.
 */
export function TitleCount({ title }: { title: string }) {
  return (
    <FieldHint className="mt-1">
      {titleLength(title)} / {TITLE_MAX} characters.
    </FieldHint>
  );
}
