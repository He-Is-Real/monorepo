import { StatusBadge, Text } from '@heisreal/web-ui';
import { aiCheckBadge, type AiCheckState } from './ai-check-api';

/** A story's main rating, or why it has none. On a card, nothing when there is nothing to say. */
export function AiCheckCell({
  check,
  className,
}: {
  check: { state: AiCheckState; main: number | null } | undefined;
  className: string;
}) {
  const badge = check && aiCheckBadge(check.state, check.main);
  return (
    <td
      className={`${badge ? '' : 'hidden'} ${className}`}
      data-list-ai-check={check?.state ?? ''}
    >
      {badge ? (
        <>
          <span className="sr-only xl:hidden">AI check: </span>
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        </>
      ) : (
        <Text as="span" size="small" tone="quiet">
          No rating
        </Text>
      )}
    </td>
  );
}
