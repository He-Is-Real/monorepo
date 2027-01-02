'use client';

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { read } from '@/components/ai-check/admin-api';
import { emptyAnswer, staffProblem } from '@/components/admin/staff-problem';
import { type ApiUser, StaleVersion } from '@/lib/api-user';
import type { DatasetStory, Draft, StoryPatch, Words } from './dataset-model';

const LIST = '/v1/admin/rating-test-stories';
export const pathOf = (id: string) => `${LIST}/${encodeURIComponent(id)}`;

/** What the page knows of one story beyond its row. */
export interface Work {
  /** Once it has been opened. */
  words?: Words;
  draft?: Draft;
  doing?: 'reading' | 'saving';
  /** Someone else saved it since it was read: nothing more is saved before it is read again. */
  isStale?: boolean;
  problem?: ReactNode;
  /** What just happened here. */
  done?: 'saved' | 'reloaded';
}

/**
 * The test stories, and what is typed on them. A story's words are asked for when it is opened, and
 * kept while the page is open. What is typed stays with its story until it is saved or cancelled,
 * also when the story is read again.
 */
export function useDataset(client: ApiUser) {
  const [stories, setStories] = useState<DatasetStory[] | null>(null);
  /** Why there is no list. */
  const [problem, setProblem] = useState<ReactNode>(null);
  const [attempt, setAttempt] = useState(0);
  const [work, setWork] = useState<Record<string, Work>>({});
  /** The save that went through last. */
  const [saved, setSaved] = useState<DatasetStory | null>(null);

  useEffect(() => {
    let gone = false;
    read<{ data: DatasetStory[] }>(client, LIST).then(
      ({ data }) => !gone && setStories(data),
      (err: unknown) =>
        !gone &&
        setProblem(staffProblem(err, 'The test stories couldn’t be loaded.')),
    );
    return () => {
      gone = true;
    };
  }, [client, attempt]);

  const update = useCallback(
    (id: string, now: Partial<Work>) =>
      setWork((all) => ({ ...all, [id]: { ...all[id], ...now } })),
    [],
  );
  const replace = (story: DatasetStory) =>
    setStories(
      (all) => all?.map((s) => (s.id === story.id ? story : s)) ?? null,
    );

  /** The story as it is now, with its words. */
  const readStory = async (id: string) => {
    const { body, transcript, ...story } = await read<DatasetStory & Words>(
      client,
      pathOf(id),
    );
    replace(story);
    update(id, { words: { body, transcript } });
  };

  /** Reads a story, or says why it couldn't be. */
  const load = async (id: string, done?: Work['done']) => {
    update(id, { doing: 'reading', problem: undefined });
    try {
      await readStory(id);
      update(id, { doing: undefined, isStale: false, done });
    } catch (err) {
      update(id, {
        doing: undefined,
        problem: staffProblem(err, 'The story couldn’t be loaded.'),
      });
    }
  };

  const save = async (story: DatasetStory, patch: StoryPatch) => {
    const { id } = story;
    update(id, { doing: 'saving', problem: undefined, done: undefined });
    setSaved(null);
    try {
      const { data, reference } = await client.command<{ version: number }>(
        pathOf(id),
        {
          method: 'PATCH',
          mergePatch: true,
          version: story.version,
          body: patch,
        },
      );
      if (!data) throw emptyAnswer(reference);
      const now = {
        ...story,
        expected: { ...story.expected, ...patch.expected },
        expectedNote: patch.expectedNote ?? story.expectedNote,
        version: data.version,
        changedByEmail: null,
        changedAt: new Date().toISOString(),
      };
      replace(now);
      setSaved(now);
      update(id, { draft: undefined });
    } catch (err) {
      return update(
        id,
        err instanceof StaleVersion
          ? { doing: undefined, isStale: true }
          : {
              doing: undefined,
              problem: staffProblem(err, 'The story couldn’t be saved.'),
            },
      );
    }
    // Who saved it, and when, in api-admin's words. Without them it is saved all the same.
    await readStory(id).catch(() => undefined);
    update(id, { doing: undefined, done: 'saved' });
  };

  return {
    stories,
    problem,
    again: () => {
      setProblem(null);
      setAttempt((n) => n + 1);
    },
    work,
    saved,
    /** Gets a story ready to be looked at. */
    open: (id: string) => {
      const { words, doing } = work[id] ?? {};
      update(id, { done: undefined });
      if (!words && !doing) void load(id);
    },
    type: (id: string, draft: Draft) =>
      update(id, { draft, done: undefined, problem: undefined }),
    save,
    reload: (id: string) => load(id, 'reloaded'),
    /** As when a save is refused because someone else saved first: what is typed stays. */
    behind: (id: string) => update(id, { isStale: true, done: undefined }),
    /** Drops what is typed. A story behind someone else's change is read anew when it is next opened. */
    cancel: (id: string) =>
      update(id, {
        draft: undefined,
        problem: undefined,
        done: undefined,
        ...(work[id]?.isStale && { words: undefined, isStale: false }),
      }),
  };
}
