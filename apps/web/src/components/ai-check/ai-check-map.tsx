'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import type { ApiUser } from '@/lib/api-user';
import { Button, Notice, Text, TubeMap, type TubeStop } from '@heisreal/web-ui';
import { savedAt, type TestStory } from './admin-api';
import { aiCheckBadge } from './ai-check-api';
import type { Form } from './config-model';
import { DraftChanged } from './draft-changed';
import { StoryFinder } from './story-finder';
import { type AiSwitch, NOT_KNOWN } from './use-ai-switch';
import type { MapStory, useMapStory } from './use-map-story';

/** Where a station goes: the story under review, or for a test story (no page of its own) their list. */
function storyLinks(story: MapStory | null): { story: string; rating: string } {
  if (story?.kind !== 'story')
    return { story: '#test-stories', rating: '#test-stories' };
  const page = `/moderation/${encodeURIComponent(story.id)}`;
  return { story: page, rating: `${page}#ai-check-heading` };
}

/** Whose scores the map shows, or why it has none. */
function scoresLine(story: MapStory | null, draftVersion: number): string {
  if (!story) return 'No story has been checked yet. Find one above.';
  if (story.rating && story.rating.main !== null) {
    const { configVersion, at } = story.rating;
    const by =
      configVersion === null
        ? `the version ${draftVersion} draft`
        : `version ${configVersion}`;
    return `These scores: ${by}, ${savedAt(at)}.`;
  }
  const badge = aiCheckBadge(story.state, null);
  return badge ? `${badge.label}.` : 'This story has no rating yet.';
}

/** The output line: the shown rating's own areas, or the page's with no scores. */
function output(
  story: MapStory | null,
  form: Form,
  href: string,
): { main: number | null; stops: TubeStop[] } {
  const rating = story?.rating;
  const areas =
    rating && rating.main !== null
      ? rating.areas
      : form.areas.map((a) => ({ key: a.id, title: a.title, score: null }));
  return {
    main: rating?.main ?? null,
    stops: areas.map((a) => ({
      id: a.key,
      label: a.title,
      score: a.score,
      href,
    })),
  };
}

/** Why the story shown can't be checked; null when it can. */
function cannotCheck(
  story: MapStory | null,
  canTest: boolean,
  aiSwitch: AiSwitch | undefined,
): string | null {
  if (!story) return null;
  const isTest = story.kind === 'testStory';
  if (isTest && !canTest) return 'Only an Admin can check a test story.';
  // Whatever the story says: api-admin refuses the press with why.
  if (aiSwitch === NOT_KNOWN) return null;
  const sent = isTest
    ? aiSwitch?.ratesTestStories
    : aiSwitch?.ratesSubmittedStories;
  return sent === false || story.state === 'off'
    ? 'The AI check is off.'
    : null;
}

/**
 * When the page is left with a line under the map that goes, or without one that comes, as Back opens the
 * map on the story checked last, what is below waits for that story: it would move.
 */
function useHoldBelow(
  { story, problem, hold }: ReturnType<typeof useMapStory>,
  why: string | null,
  aiSwitch: AiSwitch | undefined,
) {
  const willSayWhy = aiSwitch?.ratesSubmittedStories === false;
  const willMove =
    !!story?.rating?.stale ||
    !!problem ||
    (story?.kind === 'testStory' && (why !== null) !== willSayWhy);
  const latest = useRef(willMove);
  useEffect(() => {
    latest.current = willMove;
  });
  useEffect(
    () => () => {
      if (latest.current) hold();
    },
    [hold],
  );
}

const checkLabel = (checking: boolean, draft: boolean) =>
  checking
    ? 'Checking…'
    : draft
      ? 'Check with the draft'
      : 'Check again with AI';

/** Under the map: whose scores it shows, or that new ones are on their way. */
function Scores({
  story,
  checking,
  version,
}: {
  story: MapStory | null;
  checking: boolean;
  /** The next version, which a draft becomes. */
  version: number;
}) {
  return (
    <>
      <Text
        role="status"
        size="small"
        tone="normal"
        className="mt-3"
        data-map-scores=""
      >
        {checking
          ? 'The AI is reading the story. The scores show here when it finishes.'
          : scoresLine(story, version)}
      </Text>
      {story?.rating?.stale && <DraftChanged className="mt-1" />}
    </>
  );
}

/**
 * The top of the AI check's page: the tube map (REQ-AIC-078), the box that finds a story for it, and the
 * button that checks that story (AIM-21, AIM-22).
 */
export function AiCheckMap({
  client,
  map,
  tests,
  testsProblem,
  onReadTests,
  form,
  version,
  draft,
  canTest,
  aiSwitch,
  onCheck,
}: {
  client: ApiUser;
  map: ReturnType<typeof useMapStory>;
  tests: TestStory[];
  /** Why the test stories couldn't be read, so the search finds waiting stories only. */
  testsProblem: ReactNode;
  onReadTests: () => void;
  form: Form;
  /** The title's version: the one in use, or the next for a draft. */
  version: number;
  /** Something on the page isn't saved. */
  draft: boolean;
  /** An Admin: may check test stories too. */
  canTest: boolean;
  /** What is sent to the AI now; until it is known, nothing can be checked. */
  aiSwitch: AiSwitch | undefined;
  onCheck: () => void;
}) {
  const { story, checking, problem } = map;
  const links = storyLinks(story);
  const { main, stops } = output(story, form, links.rating);
  const state = draft ? 'Draft' : 'Live';
  const areas = `${form.areas.length} area${form.areas.length === 1 ? '' : 's'}`;
  const why = cannotCheck(story, canTest, aiSwitch);
  useHoldBelow(map, why, aiSwitch);
  return (
    <>
      <TubeMap
        label={`Tube map: the story’s title, themes, body and transcript merge into the story; the system prompt, the areas and the Sharing Principles merge into configuration version ${version}, ${state.toLowerCase()}; both lines meet at the AI; then a line of ${areas} with scores ends at the main rating, the lowest stop`}
        branches={[
          {
            label: 'Story',
            href: links.story,
            parts: ['Title', 'Themes', 'Body', 'Transcript'].map((label) => ({
              label,
              href: links.story,
            })),
          },
          {
            label: `v${version} config`,
            href: '#version',
            parts: [
              { label: 'System prompt', href: '#prompt' },
              { label: areas, href: '#areas' },
              {
                label: `Sharing Principles v${form.principlesVersion}`,
                href: '#principles',
              },
            ],
          },
        ]}
        state={{ label: state, tone: draft ? 'warning' : 'success' }}
        interchange={{ label: 'AI', href: '#prompt' }}
        stops={stops}
        terminus={{
          label: 'lowest stop',
          score: main,
          href: links.rating,
        }}
      />
      <div className="mt-5 flex flex-wrap items-end gap-x-4 gap-y-3">
        <StoryFinder
          client={client}
          title={story?.title ?? ''}
          tests={tests}
          testsFailed={!!testsProblem}
          open={map.open}
        />
        <Button
          type="button"
          variant="outline"
          wrap
          disabled={!story || !aiSwitch || checking || why !== null}
          onClick={onCheck}
        >
          {checkLabel(checking, draft)}
        </Button>
      </div>
      {testsProblem && (
        <Notice
          kind="danger"
          role="alert"
          className="mt-3"
          data-finder-problem=""
        >
          <p>The test stories can’t be searched. {testsProblem}</p>
          <Button type="button" wrap className="mt-3" onClick={onReadTests}>
            Try again
          </Button>
        </Notice>
      )}
      {why && (
        <Text size="small" tone="quiet" className="mt-2" data-check-why="">
          {why}
        </Text>
      )}
      <Scores story={story} checking={checking} version={version} />
      {problem && (
        <Notice kind="danger" role="alert" className="mt-3" data-map-problem="">
          {problem}
        </Notice>
      )}
      <Text size="small" tone="quiet" className="mt-3">
        A story’s link or id opens it at once; part of a title lists matching
        stories waiting for review, and test stories.{' '}
        {draft
          ? `You have unsaved changes, so the check runs them as a draft: the result shows on the map only, and the story’s page does not change. Save as version ${version} for checks that count.`
          : 'Check again runs the current version on the story shown; the map and the story’s page update when it finishes.'}
      </Text>
      <Text size="small" tone="quiet" className="mt-3">
        The main rating is the lowest stop, set by our own code. Every station
        is a link: the story, its rating, and the fields below.
      </Text>
    </>
  );
}
