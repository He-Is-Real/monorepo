'use client';

import { type ReactNode, useEffect, useId, useRef } from 'react';
import { savedAt } from '@/components/ai-check/admin-api';
import {
  Button,
  Chip,
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Heading,
  Input,
  Quiet,
  RatingRangeBar,
  StatusBadge,
  Text,
  Textarea,
} from '@heisreal/web-ui';
import {
  checked,
  type DatasetStory,
  type Draft,
  type Group,
  GROUPS,
  shownOf,
  type StoryPatch,
  typed,
} from './dataset-model';
import type { Work } from './use-dataset';

export interface Actions {
  type: (draft: Draft) => void;
  save: (patch: StoryPatch) => void;
  /** Drops what is typed and closes the story. */
  cancel: () => void;
}

const QUICK: Group[] = ['pass', 'marginal', 'fail'];

/** What a good check should give one story, and why: the quick choices, the two numbers and the note. */
export function RangeForm({
  story,
  work: { draft, doing, isStale, done },
  actions: { type, save, cancel },
  children,
}: {
  story: DatasetStory;
  work: Work;
  actions: Actions;
  /** Why it isn't saved, above the buttons. */
  children: ReactNode;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // The button that was pressed can't be any more, or is gone: what it did gets the focus.
  useEffect(() => {
    const at = document.activeElement;
    if (done && (at === document.body || form.current?.contains(at)))
      status.current?.focus();
  }, [done]);

  const shown = shownOf(story, draft);
  const check = checked(story, draft);
  const { range, rangeError, noteError, patch } = check;
  const isDirty = check.changesRange || check.changesNote;
  const isBusy = doing !== undefined;
  const set = (now: Partial<typeof shown>) => type(typed(story, draft, now));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isDirty || isBusy || isStale) return;
    if (rangeError || noteError)
      form.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
    else save(patch);
  };

  const end = (name: 'min' | 'max', label: string) => (
    <div className="min-w-0">
      <FieldLabel htmlFor={`${id}-${name}`}>{label}</FieldLabel>
      <Input
        id={`${id}-${name}`}
        size="standard"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className="w-full"
        value={shown[name]}
        readOnly={isBusy}
        aria-invalid={rangeError ? true : undefined}
        aria-describedby={`${id}-${rangeError ? 'wrong' : 'says'}`}
        onChange={(e) => set({ [name]: e.target.value })}
      />
    </div>
  );

  return (
    <form
      ref={form}
      noValidate
      onSubmit={submit}
      aria-labelledby={`${id}-heading`}
      data-dataset-form=""
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 rounded-xl bg-raised p-4 sm:p-6"
    >
      <Heading level={4} id={`${id}-heading`}>
        What a good check should give
      </Heading>
      <fieldset className="min-w-0">
        <Text as="legend" tone="normal" weight="bold" className="mb-1.5">
          Quick choice
        </Text>
        <div className="flex flex-wrap gap-2">
          {QUICK.map((group) => {
            const { label, range: quick } = GROUPS[group];
            const isChosen =
              range?.min === quick.min && range.max === quick.max;
            return (
              <Chip
                key={group}
                chosen={isChosen}
                aria-pressed={isChosen}
                disabled={isBusy}
                onClick={() =>
                  set({ min: String(quick.min), max: String(quick.max) })
                }
              >
                <span>
                  {label}{' '}
                  <Text as="b" size="inherit" tone="normal" weight="bold">
                    {quick.min} to {quick.max}
                  </Text>
                </span>
              </Chip>
            );
          })}
        </div>
      </fieldset>
      <div>
        <div className="grid grid-cols-[minmax(0,7rem)_auto_minmax(0,7rem)] items-end justify-start gap-3">
          {end('min', 'Lowest')}
          <Text as="span" tone="quiet" aria-hidden="true" className="pb-2.5">
            to
          </Text>
          {end('max', 'Highest')}
        </div>
        {rangeError && (
          <Text
            size="small"
            tone="danger"
            weight="bold"
            role="alert"
            id={`${id}-wrong`}
            className="mt-1.5"
          >
            {rangeError}
          </Text>
        )}
      </div>
      <div>
        <RatingRangeBar
          range={range}
          groups={[GROUPS.fail.label, GROUPS.marginal.label, GROUPS.pass.label]}
        />
        {range && (
          <Text size="small" tone="quiet" id={`${id}-says`} className="mt-3">
            A rating from <b>{range.min}</b> to <b>{range.max}</b> is “as
            expected”.{' '}
            {range.min >= GROUPS.pass.range.min
              ? 'With a lowest of 75 or more, this counts as a story that should pass.'
              : 'With a lowest below 75, this counts as a story that should not pass.'}
          </Text>
        )}
      </div>
      <Field id={`${id}-note`} hint error={noteError}>
        <div>
          <FieldLabel>Note</FieldLabel>
          <Textarea
            className="min-h-36 w-full"
            required
            value={shown.note}
            readOnly={isBusy}
            onChange={(e) => set({ note: e.target.value })}
          />
          <FieldError role="alert" className="mt-1.5" />
          <FieldHint className="mt-1.5">
            {/* A final check shows counts only (REQ-AIC-008). */}
            {story.heldBack
              ? 'Why we expect this range. It is shown only on this page, as the final check gives counts and no stories, and never sent to the AI.'
              : 'Why we expect this range. It is shown beside a test result and never sent to the AI.'}
          </FieldHint>
        </div>
      </Field>
      <Quiet as="p">
        The AI’s own ratings are not shown on this page, so the range stays your
        own judgement.
      </Quiet>
      {children}
      <div className="flex flex-wrap gap-3">
        <Button
          type="submit"
          wrap
          className="flex-1 sm:flex-none"
          disabled={!isDirty || isBusy || isStale}
        >
          {doing === 'saving' ? 'Saving…' : 'Save'}
        </Button>
        <Button
          type="button"
          variant="outline"
          wrap
          className="flex-1 sm:flex-none"
          disabled={isBusy}
          onClick={cancel}
        >
          Cancel
        </Button>
      </div>
      <div className="space-y-2">
        <Text asChild size="small">
          <p
            ref={status}
            role="status"
            tabIndex={-1}
            className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1.5 outline-none"
            data-dataset-status=""
          >
            <Status done={done} check={check} isDirty={isDirty} />
          </p>
        </Text>
        <Text
          size="small"
          tone="quiet"
          className="[overflow-wrap:anywhere]"
          data-dataset-last=""
        >
          {lastChanged(story)}
        </Text>
      </div>
    </form>
  );
}

/** Whether what the form shows is saved. */
function Status({
  done,
  check: { changesRange, changesNote },
  isDirty,
}: {
  done: Work['done'];
  check: Pick<ReturnType<typeof checked>, 'changesRange' | 'changesNote'>;
  isDirty: boolean;
}) {
  if (isDirty)
    return (
      <>
        <StatusBadge tone="warning">Not saved</StatusBadge>{' '}
        <span>
          You have changed{' '}
          {[changesRange && 'the range', changesNote && 'the note']
            .filter(Boolean)
            .join(' and ')}
          .{done === 'reloaded' && ' The row above shows what is saved now.'}
        </span>
      </>
    );
  if (done === 'saved')
    return (
      <>
        <StatusBadge tone="success">Saved</StatusBadge>{' '}
        <span>Tests run from now on use this range.</span>
      </>
    );
  return done === 'reloaded' ? <span>This is what is saved now.</span> : null;
}

/** `changedAt` alone says whether it was changed: the email can be missing. */
const lastChanged = ({ changedAt, changedByEmail }: DatasetStory): string =>
  changedAt
    ? `Last changed ${changedByEmail ? `by ${changedByEmail}, ` : ''}${savedAt(changedAt)}.`
    : 'Not changed since it was added.';
