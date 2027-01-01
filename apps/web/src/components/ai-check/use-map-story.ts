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
  /** The version in use: the test stories' ratings were made with it. */
  saved: CurrentConfig | null,
  tests: TestStory[],
) {
  const first = saved?.lastCheckedStoryId;
  const version = saved?.version ?? 0;
  const [story, setStory] = useState<MapStory | null>(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(null);
  /** Goes up with each story opened: a slower one before it, or its check, is no longer wanted. */
  const turn = useRef(0);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const open = useCallback(
    async (subject: Subject): Promise<boolean> => {
      const mine = ++turn.current;
      const show = (next: MapStory) => {
        if (turn.current !== mine) return;
        stop.current?.abort();
        setChecking(false);
        setProblem(null);
        setStory(next);
      };
      if (subject.kind === 'testStory') {
        const test = tests.find((t) => t.id === subject.id);
        if (!test) return false;
        show({
          ...subject,
          title: test.title,
          state: null,
          rating: test.rating && { ...test.rating, configVersion: version },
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
          rating: aiCheck.runs[0] ?? null,
        });
        return true;
      } catch (err) {
        if (isNotFound(err)) return false;
        if (turn.current === mine)
          setProblem(staffProblem(err, 'The story couldn’t be opened.'));
        return true;
      }
    },
    [client, tests, version],
  );

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !first) return;
    opened.current = true;
    void open({ kind: 'story', id: first });
  }, [first, open]);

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
        setStory((s) => s && { ...s, state: null, rating });
        if (rating.main === null) setProblem(failedWords(rating.error));
      }
    } catch (err) {
      if (wait.signal.aborted) return;
      if (!refused(err))
        setProblem(staffProblem(err, 'The story couldn’t be checked.'));
    }
    if (!wait.signal.aborted) setChecking(false);
  };

  return { story, checking, problem, open, check };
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
