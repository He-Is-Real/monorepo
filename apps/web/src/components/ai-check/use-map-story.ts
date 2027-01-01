'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import type { ApiUser } from '@/lib/api-user';
import {
  ask,
  type CurrentConfig,
  failedWords,
  paths,
  type Rating,
  read,
  type Scores,
  type Subject,
  type TestStory,
} from './admin-api';
import type { AiCheckState } from './ai-check-api';
import { isNotFound } from './story-finder';
import { orNotYet, waitForAnswer } from './wait-for-answer';

/** The story on the map. */
export interface MapStory extends Subject {
  title: string;
  /** Why it has no rating; null for a test story. */
  state: AiCheckState;
  /** The rating drawn, and the configuration that made it (null: a draft). */
  rating: (Scores & { configVersion: number | null }) | null;
}

type Drawn = NonNullable<MapStory['rating']>;

/** The story that was opened, with what this page has checked it with. */
interface Opened extends Omit<MapStory, 'rating'> {
  /** The newest rating by a saved version; for a test story, only one made on this page. */
  saved: Drawn | null;
  /** The rating of the draft checked last, kept apart: Undo brings the saved one back. */
  draft: Drawn | null;
}

/** api-admin's `StoryModeration`, as far as the map reads it. */
interface Story {
  title: string;
  aiCheck: {
    state: AiCheckState;
    runs: (Scores & { configVersion: number })[];
  };
}

/**
 * The story on the map, and checking it: opens the story most recently checked, another when asked,
 * and draws a check's rating once it is made.
 */
export function useMapStory(
  client: ApiUser,
  saved: CurrentConfig | null,
  tests: TestStory[],
  /** The configuration that rated the test stories; null: a draft. */
  version: number | null,
  /** The page has changes that aren't saved: a draft's rating is the one to draw. */
  isDraft: boolean,
) {
  const first = saved?.lastCheckedStoryId;
  const [opened, setOpened] = useState<Opened | null>(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(null);
  /** Goes up with each story opened: a slower one before it, or its check, is no longer wanted. */
  const turn = useRef(0);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const open = useCallback(
    async (
      subject: Subject,
      wanted: () => boolean = () => true,
    ): Promise<boolean> => {
      const mine = ++turn.current;
      const show = (next: Opened) => {
        if (turn.current !== mine || !wanted()) return;
        stop.current?.abort();
        setChecking(false);
        setProblem(null);
        setOpened(next);
      };
      if (subject.kind === 'testStory') {
        const test = tests.find((t) => t.id === subject.id);
        if (!test) return false;
        show({
          ...subject,
          title: test.title,
          state: null,
          saved: null,
          draft: null,
        });
        return true;
      }
      try {
        const { title, aiCheck } = await read<Story>(
          client,
          paths.story(subject.id),
        );
        show({
          ...subject,
          title,
          state: aiCheck.state,
          saved: aiCheck.runs[0] ?? null,
          draft: null,
        });
        return true;
      } catch (err) {
        if (isNotFound(err)) return false;
        if (turn.current === mine && wanted())
          setProblem(staffProblem(err, 'The story couldn’t be opened.'));
        return true;
      }
    },
    [client, tests],
  );

  const begun = useRef(false);
  useEffect(() => {
    if (begun.current || !first) return;
    begun.current = true;
    void open({ kind: 'story', id: first });
  }, [first, open]);

  const story = opened && drawnOf(opened, tests, version, isDraft);

  // A draft's failure goes when its rating does.
  const failure =
    isDraft && !checking && opened?.draft?.main === null
      ? failedWords(opened.draft.error)
      : null;

  /** Checks the story shown. `refused` hears why it couldn't be asked, and may take it over. */
  const check = async (
    /** Asks for it, and gives the id of the rating to come. */
    how: (subject: Subject) => Promise<string>,
    refused: (err: unknown) => boolean,
  ): Promise<void> => {
    if (!story || checking) return;
    const wait = new AbortController();
    stop.current?.abort();
    stop.current = wait;
    setChecking(true);
    setProblem(null);
    try {
      const id = await how({ kind: story.kind, id: story.id });
      const rating = await waitForAnswer(
        () => orNotYet(read<Rating>(client, paths.rating(id))),
        wait.signal,
      );
      if (wait.signal.aborted) return;
      if (!rating)
        setProblem('No rating came in 10 minutes. You can check it again.');
      else {
        setOpened(
          (s) =>
            s &&
            (rating.configVersion === null
              ? { ...s, draft: rating }
              : { ...s, state: null, saved: rating }),
        );
        if (rating.configVersion !== null && rating.main === null)
          setProblem(failedWords(rating.error));
      }
    } catch (err) {
      if (wait.signal.aborted) return;
      if (!refused(err))
        setProblem(staffProblem(err, 'The story couldn’t be checked.'));
    }
    if (!wait.signal.aborted) setChecking(false);
  };

  return { story, checking, problem: problem ?? failure, open, check };
}

/** The story as the map draws it: with the draft's rating only while the page is a draft. */
function drawnOf(
  { saved, draft, ...story }: Opened,
  tests: TestStory[],
  version: number | null,
  isDraft: boolean,
): MapStory {
  if (isDraft && draft) return { ...story, state: null, rating: draft };
  const tested =
    story.kind === 'testStory'
      ? tests.find((t) => t.id === story.id)?.rating
      : null;
  const inTest = tested ? { ...tested, configVersion: version } : null;
  // A draft's test comes before what the version in use gave; after Undo, only the latter is left.
  const ofDraft = isDraft && version === null ? inTest : null;
  return { ...story, rating: ofDraft ?? saved ?? inTest };
}

/** "Check again with AI" on a story, with the version in use: for Moderators and Admins. */
export const askAgain = async (client: ApiUser, subject: Subject) =>
  (
    await ask<{ ratingId: string }>(
      client,
      `${paths.story(subject.id)}/ai-check`,
    )
  ).ratingId;

/** One check with a configuration: an Admin's draft, or a test story with the version in use. */
export const askWith = async (
  client: ApiUser,
  config: string,
  subject: Subject,
) =>
  (await ask<{ ratingId: string }>(client, paths.check(config), { subject }))
    .ratingId;
