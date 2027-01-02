'use client';

import { type ReactNode, useId, useRef } from 'react';
import { transcriptTime } from '@/components/stories/transcript';
import type { ApiUser } from '@/lib/api-user';
import { FORMAT_LABELS } from '@heisreal/story-filters';
import {
  Card,
  Heading,
  Icon,
  type IconName,
  Notice,
  Button,
  RatingRangeBar,
  StatusBadge,
  Tag,
  Text,
  TextLink,
} from '@heisreal/web-ui';
import { AiRatings } from './ai-ratings';
import {
  type DatasetStory,
  groupOf,
  GROUPS,
  isUnsaved,
  type Words,
} from './dataset-model';
import { type Actions, RangeForm } from './range-form';
import type { Work } from './use-dataset';

/** The list's columns from 1024 px: the story, its range, its note, and whether it is saved. */
export const COLUMNS =
  'gap-x-6 gap-y-2 lg:grid-cols-[minmax(0,1.3fr)_11rem_minmax(0,1.7fr)_7rem]';

const ICONS: Record<DatasetStory['primaryFormat'], IconName> = {
  written: 'document',
  video: 'play',
  audio: 'microphone',
};

interface RowActions {
  reload: () => void;
  /** Someone else saved it since it was read. */
  behind: () => void;
}

/** One test story: what is saved of it and, while it is open, its words and the form. */
export function StoryRow({
  client,
  story,
  work = {},
  isOpen,
  onToggle,
  actions,
}: {
  client: ApiUser;
  story: DatasetStory;
  work: Work | undefined;
  isOpen: boolean;
  onToggle: () => void;
  actions: Actions & RowActions;
}) {
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const { expected } = story;
  return (
    <Card
      asChild
      className={`p-4 sm:px-5 ${isOpen ? 'border-brand ring-1 ring-brand' : ''}`}
    >
      <li data-dataset-story={story.id}>
        <div className={`relative grid pr-8 lg:items-start ${COLUMNS}`}>
          <div className="flex min-w-0 items-start gap-2.5">
            <Icon
              name={ICONS[story.primaryFormat]}
              tone="quiet"
              className="mt-3 shrink-0"
            />
            <div className="min-w-0">
              <Heading level={3}>
                <TextLink asChild kind="standalone">
                  <button
                    ref={opener}
                    type="button"
                    data-dataset-open=""
                    aria-expanded={isOpen}
                    aria-controls={`${id}-panel`}
                    onClick={onToggle}
                    // The whole row above the panel can be pressed.
                    className="text-left [overflow-wrap:anywhere] after:absolute after:-inset-4 after:content-[''] sm:after:-inset-x-5"
                  >
                    {story.title}
                  </button>
                </TextLink>
              </Heading>
              <Text size="small" tone="quiet">
                {FORMAT_LABELS[story.primaryFormat]}
              </Text>
              <Tag className="mt-1.5">
                {story.heldBack ? 'Validation set' : 'Training set'}
              </Tag>
            </div>
          </div>
          <div className="lg:pt-2.5">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="sr-only">Expected </span>
              <Text as="b" tone="normal" weight="bold" data-dataset-range="">
                {expected.min} to {expected.max}
              </Text>{' '}
              <Text as="span" size="small" tone="quiet" data-dataset-group="">
                {GROUPS[groupOf(expected)].label}
              </Text>
            </p>
            <RatingRangeBar range={expected} className="mt-1.5 max-w-48" />
          </div>
          <Text
            size="small"
            tone="quiet"
            className="min-w-0 [overflow-wrap:anywhere] lg:pt-3"
            data-dataset-note=""
          >
            <span className="sr-only">Note: </span>
            {story.expectedNote}
          </Text>
          {isUnsaved(story, work.draft) && (
            <div className="lg:pt-2.5 lg:text-right">
              <StatusBadge tone="warning">Not saved</StatusBadge>
            </div>
          )}
          <Icon
            name={isOpen ? 'chevron-up' : 'chevron-down'}
            tone="quiet"
            className="absolute top-3 right-0"
          />
        </div>
        <div id={`${id}-panel`} hidden={!isOpen}>
          {isOpen && (
            <Panel
              client={client}
              story={story}
              work={work}
              actions={{
                ...actions,
                cancel: () => {
                  actions.cancel();
                  opener.current?.focus();
                },
              }}
            />
          )}
        </div>
      </li>
    </Card>
  );
}

function Panel({
  client,
  story,
  work,
  actions,
}: {
  client: ApiUser;
  story: DatasetStory;
  work: Work;
  actions: Actions & RowActions;
}) {
  const { words, problem, isStale } = work;
  if (!words)
    return (
      <div className="mt-4 border-t border-border pt-5">
        {problem ? (
          <Notice kind="danger" role="alert">
            <p>{problem}</p>
            <Button
              type="button"
              wrap
              className="mt-3"
              onClick={actions.reload}
            >
              Try again
            </Button>
          </Notice>
        ) : (
          <Text tone="quiet" role="status">
            Loading the story…
          </Text>
        )}
      </div>
    );
  let trouble: ReactNode = null;
  if (isStale)
    trouble = (
      <Notice kind="danger" role="alert" data-dataset-stale="">
        <p>Someone else changed this story. Reload to see their change.</p>
        {problem && <p className="mt-2">{problem}</p>}
        <Button
          type="button"
          wrap
          className="mt-3"
          disabled={work.doing === 'reading'}
          onClick={actions.reload}
        >
          Reload
        </Button>
      </Notice>
    );
  else if (problem)
    trouble = (
      <Notice kind="danger" role="alert">
        {problem}
      </Notice>
    );
  return (
    <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-8 border-t border-border pt-5 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] lg:items-start lg:gap-10">
      <StoryWords format={story.primaryFormat} words={words} />
      <RangeForm
        story={story}
        work={work}
        actions={actions}
        aiRatings={
          <AiRatings
            client={client}
            story={story}
            isCurrent={!work.doing && !isStale}
            onBehind={actions.behind}
          />
        }
      >
        {trouble}
      </RangeForm>
    </div>
  );
}

/** What the AI reads: the written story, or what is said in the video or recording. */
function StoryWords({
  format,
  words: { body, transcript },
}: {
  format: DatasetStory['primaryFormat'];
  words: Words;
}) {
  if (!transcript)
    return (
      <div className="min-w-0" data-dataset-words="">
        <Heading level={4} size="small" className="mb-3">
          The story
        </Heading>
        <Text
          as="div"
          size="story"
          tone="normal"
          className="max-w-measure space-y-5 whitespace-pre-line [overflow-wrap:anywhere]"
        >
          {(body ?? '')
            .split(/\n{2,}/)
            .filter((p) => p.trim())
            .map((p, i) => (
              <p key={i}>{p}</p>
            ))}
        </Text>
      </div>
    );
  return (
    <div className="min-w-0" data-dataset-words="">
      <Heading level={4} size="small">
        Transcript
      </Heading>
      <Text size="small" tone="quiet" className="mt-3">
        The words of the {format === 'audio' ? 'recording' : 'video'}, which is
        what the AI reads.
      </Text>
      <ol className="mt-3 max-w-measure space-y-5">
        {transcript.map(({ startMs, text }) => (
          <li
            key={startMs}
            className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-baseline gap-2"
          >
            <Text as="span" size="small" tone="quiet" className="tabular-nums">
              {transcriptTime(startMs)}
            </Text>
            <Text
              size="story"
              tone="normal"
              className="[overflow-wrap:anywhere]"
            >
              {text}
            </Text>
          </li>
        ))}
      </ol>
    </div>
  );
}
