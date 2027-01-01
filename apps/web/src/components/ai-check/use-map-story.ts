'use client';

import {
  type ReactNode,
  type RefObject,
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
import type { Tested } from './use-tests';
import { orNotYet, waitForAnswer } from './wait-for-answer';

/** The story on the map. */
export interface MapStory extends Subject {
  title: string;
  /** Why it has no rating; null for a test story. */
  state: AiCheckState;
  /** The rating drawn, and the configuration that made it (null: a draft). */
  rating:
    | (Drawn & {
        /** A draft's, and the page has other words than that draft. */
        stale: boolean;
      })
    | null;
}

type Drawn = Scores & { configVersion: number | null };

/** The story that was opened, with what this page has checked it with. */
interface Opened extends Omit<MapStory, 'rating'> {
  /** The visit to the page it was opened on, as the configuration read for it. */
  on?: CurrentConfig | null;
  /** The newest rating by a saved version; for a test story, only one made on this page. */
  saved: Drawn | null;
  /** The rating of the draft checked last, kept apart: Undo brings the saved one back. */
  draft: (Drawn & { words: string }) | null;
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
  /** The configuration that rated the test stories. */
  tested: Tested | null,
  /** The page has changes that aren't saved: a draft's rating is the one to draw. */
  isDraft: boolean,
  /** The configuration on the page, to tell whether a draft's rating is still of it. */
  words: string,
) {
  const first = saved?.lastCheckedStoryId;
  const [opened, setOpened] = useState<Opened | null>(null);
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(null);
  /** Goes up with each story opened: a slower one before it, or its check, is no longer wanted. */
  const turn = useRef(0);
  /** The configuration read when the page was opened, or shown again after it was left. */
  const visit = useRef<CurrentConfig | null>(null);
  const stop = useRef<AbortController | null>(null);
  /** The story the page opens with has been read, or couldn't be: what is below the map can show. */
  const [isRead, setIsRead] = useState(!first);
  const release = useCallback(() => setIsRead(true), []);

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
        setOpened({ ...next, on: visit.current });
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

  useEffect(() => {
    if (!saved || visit.current === saved) return;
    visit.current = saved;
    // Each visit opens on the story checked last; what an earlier one had opened stays only until then.
    const opening = first ? open({ kind: 'story', id: first }) : undefined;
    void Promise.resolve(opening).then(() => {
      if (visit.current !== saved) return;
      setOpened((was) => (was?.on === saved ? was : null));
      setIsRead(true);
    });
  }, [saved, first, open]);

  const story = opened && drawnOf(opened, tests, tested, isDraft, words);

  // A draft's failure goes when its rating does.
  const failure =
    !checking &&
    opened?.draft?.main === null &&
    story?.rating?.id === opened.draft.id
      ? failedWords(opened.draft.error)
      : null;

  const said = checking || !!(problem ?? failure);
  useLeave(said || !isAsOpened(opened, story, first), stop, (willChange) => {
    setChecking(false);
    if (willChange) setIsRead(false);
  });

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
              ? { ...s, draft: { ...rating, words } }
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

  return {
    story,
    read: isRead,
    release,
    checking,
    problem: problem ?? failure,
    open,
    check,
  };
}

/** Whether the map shows what the page opens it on: the story checked last, if any, with its own rating. */
const isAsOpened = (
  opened: Opened | null,
  story: MapStory | null,
  first: string | null | undefined,
) =>
  opened
    ? opened.kind === 'story' &&
      opened.id === first &&
      story?.rating?.configVersion !== null
    : !first;

/**
 * As the page is left, stops the check on its way and says whether Back will change the map, and so may
 * change its height: what is below it then waits for it.
 */
function useLeave(
  willChange: boolean,
  check: RefObject<AbortController | null>,
  onLeave: (willChange: boolean) => void,
) {
  const latest = useRef({ willChange, onLeave });
  useEffect(() => {
    latest.current = { willChange, onLeave };
  });
  useEffect(
    () => () => {
      check.current?.abort();
      latest.current.onLeave(latest.current.willChange);
    },
    [check],
  );
}

/** The story's rating in the test of the configuration whose results the page has. */
function testedOf(
  story: Subject,
  tests: TestStory[],
  tested: Tested | null,
): MapStory['rating'] {
  const rating =
    story.kind === 'testStory' && tests.find((t) => t.id === story.id)?.rating;
  if (!rating || !tested) return null;
  return { ...rating, configVersion: tested.version, stale: tested.stale };
}

/** The story as the map draws it: with a draft's rating only while the page is a draft. */
function drawnOf(
  { saved, draft, ...story }: Opened,
  tests: TestStory[],
  tested: Tested | null,
  isDraft: boolean,
  words: string,
): MapStory {
  const inTest = testedOf(story, tests, tested);
  if (isDraft) {
    const checked = draft && { ...draft, stale: draft.words !== words };
    // Of the draft's check and its test, the check, unless only the test was of the words on the page.
    const ofDraft = [checked, inTest?.configVersion === null ? inTest : null];
    const rating = ofDraft.find((r) => r && !r.stale) ?? ofDraft.find(Boolean);
    // The check has answered, whatever the story's own state is.
    if (rating) return { ...story, state: null, rating };
  }
  return { ...story, rating: saved ? { ...saved, stale: false } : inTest };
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
