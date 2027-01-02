'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  failedWords,
  read,
  savedAt,
  type Scores,
} from '@/components/ai-check/admin-api';
import { outcomeBadges } from '@/components/ai-check/test-results';
import { staffProblem } from '@/components/admin/staff-problem';
import { type ApiUser, ifMatch } from '@/lib/api-user';
import { judge } from '@heisreal/rating-outcome';
import {
  Button,
  Card,
  Notice,
  Quiet,
  type RatingRange,
  StatusBadge,
  Text,
} from '@heisreal/web-ui';
import type { DatasetStory } from './dataset-model';
import { pathOf } from './use-dataset';

/** api-admin's `RatingTestStoryRating`: one made with a saved version, or a failed attempt. */
interface PastRating extends Omit<Scores, 'areas'> {
  configVersion: number;
}

/**
 * The cover over what the AI gave an open story (AITD-7), so its range is judged first. Taking it off
 * asks for the ratings, and for the story again in case someone changed it since it was read: they are
 * judged by the range saved now. It is back whenever the story is opened. On a validation set story it
 * can't be taken off, and nothing is ever asked for.
 */
export function AiRatings({
  client,
  story,
  isCurrent,
  onBehind,
}: {
  client: ApiUser;
  story: DatasetStory;
  /** Nothing is being read or saved, and nobody else's change is known of. */
  isCurrent: boolean;
  /** Someone else saved the story since it was read. */
  onBehind: () => void;
}) {
  const shownId = useId();
  const [isOff, setIsOff] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (story.heldBack)
    return (
      <Quiet as="p" data-dataset-cover="">
        Rating on validation set is never shown to prevent over fitting AI
        parameters
      </Quiet>
    );
  return (
    <Card className="p-4" data-dataset-cover="">
      {!isOff && (
        <Text size="small" tone="quiet" className="mb-3">
          The AI ratings are hidden, apply your judgement first.
        </Text>
      )}
      <Button
        ref={button}
        type="button"
        variant="outline"
        wrap
        aria-expanded={isOff}
        aria-controls={shownId}
        onClick={() => setIsOff(!isOff)}
      >
        {isOff ? 'Hide the AI ratings' : 'Show the AI ratings'}
      </Button>
      <div id={shownId} hidden={!isOff}>
        {isOff && (
          <History
            client={client}
            story={story}
            isCurrent={isCurrent}
            onBehind={onBehind}
            onRetry={() => button.current?.focus()}
          />
        )}
      </div>
    </Card>
  );
}

/** Every rating of the story, newest first, each judged by the range as it is saved now. */
function History({
  client,
  story,
  isCurrent,
  onBehind,
  onRetry,
}: Parameters<typeof AiRatings>[0] & {
  /** "Try again" goes when it is pressed: the focus needs another place. */
  onRetry: () => void;
}) {
  const [ratings, setRatings] = useState<PastRating[] | null>(null);
  const [problem, setProblem] = useState<ReactNode>(null);
  const [attempt, setAttempt] = useState(0);
  /** The story as it was saved when the ratings were read, if that isn't what the page held. */
  const [found, setFound] = useState<DatasetStory>();
  const { id } = story;
  const [held] = useState(story.version);
  useEffect(() => {
    let gone = false;
    Promise.all([
      read<{ data: PastRating[] }>(client, `${pathOf(id)}/ratings`),
      // Nothing comes back when it is the version held.
      client.get<DatasetStory>(pathOf(id), { ifNoneMatch: ifMatch(held) }),
    ]).then(
      ([{ data }, now]) => {
        if (gone) return;
        setFound(now.data);
        setRatings(data);
      },
      (err: unknown) =>
        !gone &&
        setProblem(staffProblem(err, 'The AI ratings couldn’t be loaded.')),
    );
    return () => {
      gone = true;
    };
  }, [client, id, held, attempt]);
  const isBehind = !!found && found.version > story.version;
  // Not while the page saves: the newer version may be its own.
  useEffect(() => {
    if (isBehind && isCurrent) onBehind();
  }, [isBehind, isCurrent, onBehind]);
  const { expected } = isBehind ? found : story;

  if (problem)
    return (
      <Notice kind="danger" role="alert" className="mt-3">
        <p>{problem}</p>
        <Button
          type="button"
          wrap
          className="mt-3"
          onClick={() => {
            onRetry();
            setProblem(null);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
      </Notice>
    );
  return (
    <>
      <Text size="small" tone="quiet" role="status" className="mt-3">
        {!ratings
          ? 'Loading the AI ratings…'
          : ratings.length
            ? `Newest first, judged by the saved range, ${expected.min} to ${expected.max}.`
            : 'No saved version of the AI check has rated this story yet.'}
      </Text>
      {!!ratings?.length && (
        <ol
          aria-label="AI ratings"
          className="mt-3 divide-y divide-border border-t border-border"
        >
          {ratings.map((rating) => (
            <PastRatingLine
              key={rating.id}
              rating={rating}
              expected={expected}
            />
          ))}
        </ol>
      )}
    </>
  );
}

function PastRatingLine({
  rating: { at, configVersion, main, error },
  expected,
}: {
  rating: PastRating;
  expected: RatingRange;
}) {
  return (
    <li className="py-3">
      <Text as="span" size="small" tone="quiet" className="block">
        {savedAt(at)} ·{' '}
        <span className="whitespace-nowrap">Version {configVersion}</span>
      </Text>{' '}
      {main === null ? (
        <Text as="span" size="small" tone="normal" className="mt-1 block">
          {error === 'paused'
            ? 'The rating couldn’t be made: that month’s budget was spent.'
            : failedWords(error)}
        </Text>
      ) : (
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Text as="span" size="small" tone="normal">
            AI gave{' '}
            <Text as="b" size="inherit" tone="normal" weight="bold">
              {main}
            </Text>
          </Text>{' '}
          {/* Without "Close": only whether it is in the range, and which way it missed. */}
          {outcomeBadges({ ...judge(expected, main), close: false }).map(
            ({ tone, label }) => (
              <StatusBadge key={label} tone={tone}>
                {label}
              </StatusBadge>
            ),
          )}
        </span>
      )}
    </li>
  );
}
