import { cn, Text, textVariants } from '@heisreal/web-ui';
import { Fragment } from 'react';
import { foldLabel, type RedlineItem, type Segment } from '@/lib/redline';

/**
 * What changed between two versions of a legal text (plan 4e), the one redline people see before
 * re-agreeing and admins see before saving: one column at every size, in the site's reading
 * style. Added words are underlined in green, removed ones struck through in red, and neither
 * relies on colour: they are `<ins>` and `<del>`, each named for screen readers ("added",
 * "removed"). Unchanged sections and paragraphs fold into a line saying how many. `boxed={false}`
 * drops its own box and name for a holder that has both (the folded texts' ScrollBox).
 */
export function Redline({
  items,
  label = 'What changed',
  boxed = true,
  className = '',
}: {
  items: RedlineItem[];
  /** The region's name for screen readers. */
  label?: string;
  /** Its own box and name; false inside a holder that has both. */
  boxed?: boolean;
  className?: string;
}) {
  const Box = boxed ? 'section' : 'div';
  return (
    <Box
      aria-label={boxed ? label : undefined}
      data-redline=""
      className={cn(
        'space-y-3 [overflow-wrap:anywhere]',
        boxed && 'rounded-xl border border-border bg-card px-4 py-4 sm:px-5',
        textVariants({ tone: 'quiet' }),
        className,
      )}
    >
      {items.length === 0 ? (
        <p data-redline-empty="">No words have changed.</p>
      ) : (
        items.map((item, i) =>
          item.type === 'fold' ? (
            <Text
              key={i}
              size="small"
              tone="quiet"
              data-redline-fold=""
              className="text-center"
            >
              {foldLabel(item)}
            </Text>
          ) : (
            <Text
              key={i}
              size="inherit"
              {...(item.heading ? { tone: 'normal', weight: 'bold' } : {})}
            >
              <Segments segments={item.segments} />
            </Text>
          ),
        )
      )}
    </Box>
  );
}

function Segments({ segments }: { segments: Segment[] }) {
  return segments.map((s, i) => {
    // Removed words straight before added ones: a space between the two marks.
    const gap =
      s.kind === 'removed' && segments[i + 1]?.kind === 'added' ? ' ' : '';
    if (s.kind === 'same') return <Fragment key={i}>{s.text}</Fragment>;
    return (
      <Fragment key={i}>
        {s.kind === 'added' ? (
          <Text
            as="ins"
            size="inherit"
            tone="normal"
            className="rounded-sm bg-success/10 underline decoration-success decoration-2 underline-offset-[3px]"
          >
            <span className="sr-only">[added: </span>
            {s.text}
            <span className="sr-only">]</span>
          </Text>
        ) : (
          <del className="rounded-sm bg-danger/10 line-through decoration-danger decoration-2">
            <span className="sr-only">[removed: </span>
            {s.text}
            <span className="sr-only">]</span>
          </del>
        )}
        {gap}
      </Fragment>
    );
  });
}
