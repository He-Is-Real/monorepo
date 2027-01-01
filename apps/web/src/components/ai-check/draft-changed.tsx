import { Text } from '@heisreal/web-ui';

/** Beside what a draft gave, once the page has other words than that draft. */
export const DraftChanged = (props: { className?: string }) => (
  <Text size="small" tone="warning" data-draft-changed="" {...props}>
    You have changed the draft since this test.
  </Text>
);
