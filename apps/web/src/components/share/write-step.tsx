import { useEffect, useState } from 'react';
import {
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Input,
  Text,
  Textarea,
} from '@heisreal/web-ui';
import { useLimitedField } from '@/lib/limited-field';
import { ImagePanel } from './image-panel';
import { type ShareApi, TITLE_MAX } from './share-api';
import { type HeadingRef, useLimits } from './share-steps';
import { isEmpty, writeProblems } from './step-checks';
import { StepHeading, TitleCount } from './step-layout';
import { SaveState, StepActions, useSaveAndExit } from './save-and-exit';
import { type PictureGate, useEarlierPicture } from './story-picture';
import type { Draft } from './use-draft';

/** A written story's title, text and optional picture. */
export function WriteStep({
  heading,
  draft,
  calls,
  owner,
  picture,
  checks,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: Draft;
  calls: ShareApi;
  owner: string;
  picture: PictureGate;
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  onNext: () => void;
  onBack: () => void;
}) {
  const limits = useLimits();
  const titleField = useLimitedField(draft.fields.title, TITLE_MAX, (title) =>
    draft.update({ title }),
  );
  const bodyField = useLimitedField<HTMLTextAreaElement>(
    draft.fields.body,
    limits.storyText.max,
    (body) => draft.update({ body }),
  );
  const earlier = useEarlierPicture(
    calls,
    draft.draftId,
    draft.current,
    false,
    draft.reloads,
  );
  // The draft exists once it has its title and text, so the picture comes after them.
  const preparePicture = async () => {
    if (!draft.fields.title.trim() || !draft.fields.body.trim()) {
      return 'Write your title and your story first, then add a picture.';
    }
    if (!(await draft.flush())) {
      return 'Your story couldn’t be saved yet, so the picture can’t be added. Please try again.';
    }
    const { draftId: id, version } = draft.current();
    if (!id || !version) return 'Your story isn’t saved yet. Please try again.';
    return { draftId: id, version };
  };
  const [problems, setProblems] = useState<{ title?: string; body?: string }>(
    {},
  );
  /** The step's Continue checks, shown; true if nothing is missing. */
  const check = () => {
    const p = writeProblems(draft.fields);
    setProblems(p);
    return isEmpty(p) && !picture.blocked();
  };
  useEffect(() => {
    if (checks > 0) check();
    // Only when the steps at the top ask (`checks` changes), with the values of that moment.
  }, [checks]);
  const length = [...draft.fields.body.trim()].length;
  // The maximum counts the whole text, as the database does.
  const fullLength = [...draft.fields.body].length;
  const exit = useSaveAndExit(draft, picture);
  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!check()) return;
        if (await picture.ready(draft.flush)) onNext();
      }}
    >
      <StepHeading heading={heading}>Write your story</StepHeading>
      <div className="flex flex-col gap-5">
        <Field id="story-title" hint error={problems.title}>
          <div>
            <FieldLabel>Title</FieldLabel>
            <Input
              size="standard"
              readOnly={draft.catchingUp}
              {...titleField}
            />
            <TitleCount title={draft.fields.title} />
            <FieldError className="mt-1" />
          </div>
        </Field>
        <Field id="story-body" hint error={problems.body}>
          <div>
            <FieldLabel>Your story</FieldLabel>
            <Textarea
              className="min-h-72"
              readOnly={draft.catchingUp}
              {...bodyField}
            />
            <FieldHint className="mt-1">
              {length.toLocaleString('en-GB')} /{' '}
              {limits.storyText.max.toLocaleString('en-GB')} characters. At
              least {limits.storyText.min.toLocaleString('en-GB')} to submit.
            </FieldHint>
            {fullLength > limits.storyText.max && (
              <Text role="alert" size="small" tone="danger" className="mt-1">
                This is over the current limit of{' '}
                {limits.storyText.max.toLocaleString('en-GB')} characters.
                Shorten it before you submit; your shorter versions are saved as
                you go.
              </Text>
            )}
            <FieldError className="mt-1" />
          </div>
        </Field>
        <div>
          <Text weight="bold" className="mb-1.5">
            A picture (optional)
          </Text>
          <ImagePanel
            calls={calls}
            owner={owner}
            format="written"
            draftId={draft.draftId}
            earlier={earlier?.image ?? null}
            prepare={preparePicture}
            setVersion={draft.setVersion}
            current={draft.current}
            changedElsewhere={draft.changedElsewhere}
            whenStale={draft.whenStale}
            onState={picture.onState}
            maxBytes={limits.uploads.imageMaxBytes}
            reloads={draft.reloads}
            conflicted={draft.conflicted}
            knowPicture={draft.knowPicture}
          />
          {picture.problem && (
            <Text role="alert" tone="danger" className="mt-2">
              {picture.problem}
            </Text>
          )}
        </div>
      </div>
      <SaveState draft={draft} exit={exit} />
      <StepActions draft={draft} exit={exit} onBack={onBack} />
    </form>
  );
}
