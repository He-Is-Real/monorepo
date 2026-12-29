import { useEffect, useState } from 'react';
import { Field, FieldError, FieldLabel, Input, Text } from '@heisreal/web-ui';
import { useLimitedField } from '@/lib/limited-field';
import { SaveState, StepActions, useSaveAndExit } from './save-and-exit';
import { TITLE_MAX } from './share-api';
import type { HeadingRef } from './share-steps';
import { titleProblem } from './step-checks';
import { StepHeading, TitleCount } from './step-layout';
import type { Draft } from './use-draft';

const ABOUT = 'story-title-about';

/** A video or audio story's title, before its upload (REQ-SHR-192). Its first save makes the draft. */
export function TitleStep({
  heading,
  draft,
  checks,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: Draft;
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  onNext: () => void;
  onBack: () => void;
}) {
  const field = useLimitedField(draft.fields.title, TITLE_MAX, (title) =>
    draft.update({ title }),
  );
  // What the box shows, not the draft: a phone's keyboard composes a word, which the draft gets
  // only once it is finished.
  const missing = titleProblem(field.value);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (checks > 0) setAsked(true);
  }, [checks]);
  const exit = useSaveAndExit(draft);
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (missing) return;
        // The upload step says how the save goes, and starts no upload before it.
        void draft.flush();
        onNext();
      }}
    >
      <StepHeading heading={heading}>Give your story a title</StepHeading>
      <Field
        id="story-title"
        hint
        describedBy={ABOUT}
        error={asked ? missing : null}
      >
        <div>
          <FieldLabel>Title</FieldLabel>
          <Input size="standard" glow readOnly={draft.catchingUp} {...field} />
          <TitleCount title={draft.fields.title} />
          <FieldError className="mt-1" />
        </div>
      </Field>
      <Text id={ABOUT} size="small" tone="quiet" className="mt-3">
        A few words people will see first. You can change it later.
      </Text>
      <SaveState draft={draft} exit={exit} />
      <StepActions
        draft={draft}
        exit={exit}
        onBack={onBack}
        continueOff={!!missing}
      />
    </form>
  );
}
