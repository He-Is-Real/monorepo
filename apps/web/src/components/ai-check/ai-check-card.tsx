'use client';

import { useState } from 'react';
import {
  Button,
  Card,
  Disclosure,
  Heading,
  Notice,
  RadioGroup,
  RatingFigure,
  StatusBadge,
  Text,
} from '@heisreal/web-ui';
import {
  listTime,
  type ModerationStory,
} from '@/components/moderation/moderation-api';
import type { ApiUser } from '@/lib/api-user';
import {
  aiCheckBadge,
  type AiCheckState,
  type RatingRun,
  type StoryAiCheck,
} from './ai-check-api';
import { AreaRatings } from './area-ratings';
import { useCheckAgain } from './use-check-again';

/** The states a check can be asked for in; in the others one is coming, or can't be made. */
const CHECKABLE: AiCheckState[] = ['rated', 'failed', null];

/**
 * The AI check of a story, between the story and the decision on its review page: its main rating
 * with one bar per area, or why there is none; "Check again with AI"; and every earlier run to look
 * at. Nothing else on the page waits for it, and what goes wrong in it is said in it.
 */
export function AiCheckCard({
  story,
  check: read,
  offered,
  client,
  look,
}: {
  story: ModerationStory;
  /** As the page last read it. Missing from an api-admin older than this page (during a deploy). */
  check: StoryAiCheck | undefined;
  /** Whether submitted stories are sent to the AI now: while not, no check is offered. */
  offered: boolean;
  client: ApiUser;
  /** Reads the story again, unless the page is hidden; the answer comes back as `check`. */
  look: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const again = useCheckAgain(story.id, read, client, look);
  const check = again.shown;
  // Never checked, and nothing is coming (a draft, or published before there was an AI check).
  if (!check || (!check.state && check.runs.length === 0)) return null;

  const { state, runs } = check;
  const shown =
    runs.find((r) => r.id === picked) ?? (state === 'rated' ? runs[0] : null);
  const number = (run: RatingRun) => runs.length - runs.indexOf(run);
  return (
    <Card
      asChild
      className="mx-auto mt-12 w-full max-w-measure min-w-0 p-4 sm:p-6"
    >
      <section aria-labelledby="ai-check-heading" data-ai-check={state ?? ''}>
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <Heading level={2} id="ai-check-heading">
            AI check
          </Heading>
          {shown && (
            <Text size="small" tone="quiet" data-ai-shown="">
              Showing run {number(shown)} ·{' '}
              <time dateTime={shown.at}>{listTime(shown.at)}</time> ·
              configuration v{shown.configVersion}
            </Text>
          )}
        </div>
        {state !== 'rated' && <WithoutRating story={story} check={check} />}
        {shown && <Run run={shown} number={number(shown)} />}
        {offered && CHECKABLE.includes(state) && (
          <div className="mt-5">
            <Button
              variant="outline"
              wrap
              disabled={again.waiting}
              onClick={() => {
                setPicked(null);
                again.ask();
              }}
            >
              {again.waiting ? 'Checking again…' : 'Check again with AI'}
            </Button>
          </div>
        )}
        {again.problem && (
          <Notice
            kind="danger"
            role="alert"
            className="mt-4"
            data-ai-check-problem=""
          >
            {again.problem}
          </Notice>
        )}
        {/* In the page before its words, so a screen reader hears them come. */}
        <Text
          size="small"
          tone="quiet"
          role="status"
          className="mt-2 empty:mt-0"
        >
          {again.news}
        </Text>
        <Runs check={check} shown={shown} number={number} onPick={setPicked} />
      </section>
    </Card>
  );
}

/** Why the story has no rating now. */
function WithoutRating({
  story,
  check,
}: {
  story: ModerationStory;
  check: StoryAiCheck;
}) {
  const badge = aiCheckBadge(check.state, null);
  return (
    <div data-ai-state="">
      {badge && (
        <p className="mb-3">
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        </p>
      )}
      <Text size="small" tone="quiet">
        {whyNoRating(story, check)}
      </Text>
    </div>
  );
}

const resumeDay = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

function whyNoRating(story: ModerationStory, check: StoryAiCheck): string {
  const file = story.primaryFormat === 'audio' ? 'recording' : 'video';
  switch (check.state) {
    case 'queued':
      return 'The words are there; the rating usually takes under a minute. This page refreshes itself.';
    case 'waitingForTranscript':
      return `The transcript of this ${file} is still being made. The AI check starts once it is stored.`;
    case 'missingTranscript':
      return `The transcript for this ${file} couldn’t be made, so the story never reached the AI check. An Admin approves this story.`;
    case 'paused':
      return check.resumesOn
        ? `The month’s AI budget is spent. Ratings start again on ${resumeDay.format(new Date(check.resumesOn))}.`
        : 'The month’s AI budget is spent.';
    case 'off':
      return 'Stories aren’t sent to the AI at the moment.';
    case 'failed':
      return whyItFailed(story, check.runs);
  }
  return 'This story has no rating since it was last sent for review.';
}

/** The failed attempt, when there is one since the story last entered "Waiting for review". */
function whyItFailed(story: ModerationStory, runs: RatingRun[]): string {
  const since = story.statusLog
    .filter((e) => e.action === 'sent' || e.action === 'returnedToQueue')
    .at(-1)?.at;
  const last = runs[0];
  if (!last?.error || (since && Date.parse(last.at) < Date.parse(since)))
    return 'No rating came back from the AI check.';
  // Only a connection that fails is tried again; an answer we can't use is not.
  return last.error === 'unavailable'
    ? `The AI check was tried 3 times, last on ${listTime(last.at)}, and failed each time.`
    : `The AI check was tried on ${listTime(last.at)} and failed.`;
}

/** One run: its main rating and a bar per area, or that it has none. */
function Run({ run, number }: { run: RatingRun; number: number }) {
  if (run.main === null) {
    return (
      <Text className="mt-4" data-ai-run-failed="">
        Run {number} couldn’t be made, so it has no ratings.
      </Text>
    );
  }
  return (
    <>
      <RatingFigure rating={run.main} label="Main rating" className="my-5" />
      <AreaRatings areas={run.areas} configVersion={run.configVersion} />
    </>
  );
}

/** Every run as a list to pick from, unless the only one is already shown. */
function Runs({
  check: { state, runs },
  shown,
  number,
  onPick,
}: {
  check: StoryAiCheck;
  shown: RatingRun | null;
  number: (run: RatingRun) => number;
  onPick: (id: string) => void;
}) {
  const only = runs.length === 1;
  if (
    runs.length === 0 ||
    (only && (state === 'rated' || !runs[0].areas.length))
  )
    return null;
  return (
    <Disclosure
      summary={only ? 'See the earlier run' : `See all ${runs.length} runs`}
      className="mt-3"
      data-ai-runs=""
    >
      <RadioGroup
        legend="Run shown"
        value={shown?.id ?? ''}
        onValueChange={onPick}
        options={runs.map((run) => {
          const badge = aiCheckBadge('failed', run.main);
          return {
            value: run.id,
            label: `Run ${number(run)} · ${listTime(run.at)} · configuration v${run.configVersion}`,
            end: badge && (
              <StatusBadge tone={badge.tone}>
                {run.main !== null && (
                  <span className="sr-only">main rating </span>
                )}
                {badge.label}
              </StatusBadge>
            ),
          };
        })}
      />
      <Text size="small" tone="quiet" className="mt-2">
        Pick a run to see its rating and bars above; the page opens on the
        newest. Small moves between runs are the nature of the tool.
      </Text>
    </Disclosure>
  );
}
