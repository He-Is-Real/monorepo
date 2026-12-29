import { useEffect, useState } from 'react';
import {
  Chip,
  ChipTick,
  Field,
  FieldHint,
  FieldLabel,
  Input,
  Text,
  Textarea,
} from '@heisreal/web-ui';
import { ThemePicker } from '@/components/themes/theme-picker';
import { useLimitedField } from '@/lib/limited-field';
import type { ThemeCategory } from './share-api';
import {
  type HeadingRef,
  BODY_LABEL,
  themeRule,
  useLimits,
} from './share-steps';
import { detailsProblem } from './step-checks';
import { OverBodyLimit, StepHeading } from './step-layout';
import { SaveState, StepActions, useSaveAndExit } from './save-and-exit';
import type { Draft } from './use-draft';

/** The most characters: the contract's `maxLength`, which api-user enforces too. */
const NAME_MAX = 80;

/** The optional first name, a video or audio story's optional body, and the story's themes. */
export function DetailsStep({
  heading,
  draft,
  themes,
  checks,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: Draft;
  themes: ThemeCategory[];
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  onNext: () => void;
  onBack: () => void;
}) {
  const limits = useLimits();
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = draft.fields.themeIds;
  const { min, max } = limits.themes;
  /** The step's Continue check, shown; true if nothing is missing. */
  const check = () => {
    const p = detailsProblem(chosen, limits.themes);
    setProblem(p);
    return !p;
  };
  useEffect(() => {
    if (checks > 0) check();
    // Only when the steps at the top ask (`checks` changes), with the values of that moment.
  }, [checks]);
  const exit = useSaveAndExit(draft);
  const nameField = useLimitedField(
    draft.fields.bylineName,
    NAME_MAX,
    (bylineName) => draft.update({ bylineName }),
  );
  const bodyField = useLimitedField<HTMLTextAreaElement>(
    draft.fields.body,
    limits.storyText.max,
    (body) => draft.update({ body }),
  );
  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!check()) return;
        if (await draft.flush()) onNext();
      }}
    >
      <StepHeading heading={heading}>Add some details</StepHeading>
      <div className="flex flex-col gap-6">
        <Field id="story-name" hint>
          <div>
            <FieldLabel>
              Your first name{' '}
              <Text as="span" size="inherit" tone="quiet" weight="regular">
                (optional)
              </Text>
            </FieldLabel>
            {/* "Anonymous" is the name it shows when left empty, so it reads as text, not a faint example. */}
            <Input
              size="standard"
              // eslint-disable-next-line @heisreal/web-ui/no-text-look -- "Anonymous" reads as the name it will show, not a faint example (placeholder colour, no piece)
              className="placeholder:text-secondary-text focus:placeholder:text-transparent"
              placeholder="Anonymous"
              autoComplete="given-name"
              readOnly={draft.catchingUp}
              {...nameField}
            />
            <FieldHint className="mt-1">
              Shown with your story. Leave it empty to share as Anonymous.
            </FieldHint>
          </div>
        </Field>
        {draft.format !== 'written' && (
          <Field id="story-body" hint>
            <div>
              <FieldLabel>
                {BODY_LABEL}{' '}
                <Text as="span" size="inherit" tone="quiet" weight="regular">
                  (optional)
                </Text>
              </FieldLabel>
              <Textarea
                className="min-h-24"
                readOnly={draft.catchingUp}
                {...bodyField}
              />
              <FieldHint className="mt-1">
                In a sentence or two, what is your story about?
              </FieldHint>
              <OverBodyLimit
                body={draft.fields.body}
                max={limits.storyText.max}
              />
            </div>
          </Field>
        )}
        <fieldset aria-describedby="story-themes-hint">
          <Text as="legend" weight="bold" className="mb-1.5">
            Which themes fit your story?
          </Text>
          <Text
            id="story-themes-hint"
            size="small"
            tone="quiet"
            className="mb-3"
          >
            {chosen.length > 0
              ? `${chosen.length} of ${max} chosen. `
              : `${themeRule(min, max)}. `}
            They help people find it.
          </Text>
          <ThemePicker
            categories={themes}
            chosen={chosen}
            renderTheme={(t) => {
              const on = chosen.includes(t.id);
              return (
                <Chip asChild chosen={on}>
                  <label className="cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={on}
                      disabled={!on && chosen.length >= max}
                      onChange={() =>
                        draft.update({
                          themeIds: on
                            ? chosen.filter((id) => id !== t.id)
                            : [...chosen, t.id],
                        })
                      }
                    />
                    {on && <ChipTick />}
                    {t.name}
                  </label>
                </Chip>
              );
            }}
          />
          {problem && (
            <Text role="alert" size="small" tone="danger" className="mt-2">
              {problem}
            </Text>
          )}
        </fieldset>
      </div>
      <SaveState draft={draft} exit={exit} />
      <StepActions draft={draft} exit={exit} onBack={onBack} />
    </form>
  );
}
