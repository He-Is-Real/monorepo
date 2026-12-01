import { Text } from '@heisreal/web-ui';
import type { HeadingRef } from './share-steps';
import { primary, secondary, StepHeading } from './step-layout';

/** "Thank you": the story is waiting for review. */
export function DoneStep({ heading }: { heading: HeadingRef }) {
  return (
    <div className="text-center">
      <StepHeading heading={heading}>
        Thank you for sharing your story
      </StepHeading>
      <Text tone="quiet" className="mb-6">
        It’s waiting for review. Our team reads every story before it goes on
        the site.
      </Text>
      <div className="flex flex-col justify-center gap-3 sm:flex-row">
        <a href="/stories" className={primary}>
          Read other stories
        </a>
        <a href="/" className={secondary}>
          Home
        </a>
      </div>
    </div>
  );
}
