import { cva, type VariantProps } from 'class-variance-authority';

/**
 * The site's text field look, shared by `Select` (closed), `Input` and `Textarea`: the theme's
 * input border and background, a teal focus ring.
 */
export const FIELD_BASE =
  'w-full rounded-lg border border-input bg-input-background text-foreground outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50';

/** The drop-down's field: 44 px tall, small text. `Select` and the compact `Input`. */
export const COMPACT_FIELD = `${FIELD_BASE} h-11 min-w-0 text-sm focus-visible:border-ring focus-visible:ring-ring/30`;

/**
 * Text boxes and text areas (Joel, 20 November 2026): one look, the drop-down's corners,
 * edge and teal focus ring, in two sizes:
 * - `compact`: small text, 44 px tall, for a search box beside drop-downs (Stories, the
 *   moderators' list, the theme picker's search).
 * - `standard`: normal text, at least 44 px, everywhere people type (sharing a story, admin
 *   forms, moderators' notes, "Delete my account").
 */
export const fieldVariants = cva('', {
  variants: {
    size: {
      compact: `${COMPACT_FIELD} px-3 placeholder:text-faint aria-[invalid=true]:border-danger`,
      standard: `${FIELD_BASE} min-h-11 px-3 py-2.5 text-base placeholder:text-faint focus-visible:border-ring focus-visible:ring-ring/30 aria-[invalid=true]:border-danger`,
    },
    /**
     * The theme's teal edge and a soft ring at all times, for the one box a page waits for.
     * Focus adds the site's outline around the ring. Forced colours drop the ring, so the edge
     * takes the system's highlight colour.
     */
    glow: {
      true: 'border-ring ring-[3px] ring-ring/35 focus-visible:ring-ring/35 focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring focus-visible:outline-solid forced-colors:border-[Highlight]',
    },
  },
  defaultVariants: { size: 'compact' },
});

export type FieldSize = NonNullable<VariantProps<typeof fieldVariants>['size']>;
