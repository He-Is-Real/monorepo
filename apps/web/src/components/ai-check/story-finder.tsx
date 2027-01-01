'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import type { ListItem } from '@/components/moderation/moderation-api';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import {
  Combobox,
  type ComboboxGroup,
  FieldLabel,
  StatusBadge,
} from '@heisreal/web-ui';
import { read, type Subject, type TestStory } from './admin-api';
import { aiCheckBadge, type AiCheckState } from './ai-check-api';
import { storyIn } from './config-model';

type Row = ListItem & {
  aiCheck?: { state: AiCheckState; main: number | null };
};

/** How long typing pauses before the stories are searched. */
const TYPING_MS = 250;
/** The most matches of each kind. */
const MOST = 5;
/** api-admin's limit on a title search. */
const SEARCH_MAX = 100;

/** The message while no waiting story matches: the test stories decide what is said. */
const NONE_WAITING = 'none';

const BOX = 'ai-check-story';

/**
 * "Story on the map" (AIM-21): one box for a story's link, its id or part of a title. A link or an
 * id opens that story; part of a title lists the stories waiting for review and the test stories
 * that have it, each under its own heading.
 */
export function StoryFinder({
  client,
  title,
  tests,
  testsFailed,
  open,
}: {
  client: ApiUser;
  /** The title of the story on the map, shown while nothing is being typed. */
  title: string;
  tests: TestStory[];
  /** They couldn't be read: only waiting stories are searched. */
  testsFailed: boolean;
  /**
   * Puts a story on the map, if it is still `wanted` once read; false when there is no such story.
   */
  open: (subject: Subject, wanted?: () => boolean) => Promise<boolean>;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<Row[]>([]);
  const [message, setMessage] = useState<ReactNode>(null);
  const search = useRef(0);
  /** Goes up with each change of the words: what was looked up for the ones before is dropped. */
  const edits = useRef(0);
  const words = (typed ?? '').trim();
  const matches = words
    ? tests
        .filter((t) => t.title.toLowerCase().includes(words.toLowerCase()))
        .slice(0, MOST)
    : [];

  const done = () => {
    search.current++;
    setTyped(null);
    setWaiting([]);
    setMessage(null);
  };

  /** Opens the story `id` names; false when there is none. */
  const openId = async (id: string, mine: number) => {
    const edit = edits.current;
    const found = await open(
      { kind: tests.some((t) => t.id === id) ? 'testStory' : 'story', id },
      () => edits.current === edit,
    );
    if (found && search.current === mine) done();
    return found;
  };

  const find = async (text: string, entered: boolean) => {
    const mine = ++search.current;
    const named = storyIn(text);
    setMessage('Looking…');
    try {
      if (named && (named.sure || entered) && (await openId(named.id, mine)))
        return;
      if (search.current !== mine) return;
      const query = [...text].slice(0, SEARCH_MAX).join('');
      const { data } = await read<{ data: Row[] }>(
        client,
        `/v1/moderation/stories?${new URLSearchParams({ q: query, limit: String(MOST) })}`,
      );
      if (search.current !== mine) return;
      setWaiting(data);
      setMessage(data.length > 0 ? null : NONE_WAITING);
    } catch (err) {
      if (search.current !== mine) return;
      setWaiting([]);
      setMessage(staffProblem(err, 'The stories couldn’t be searched.'));
    }
  };
  // Always the newest one, so the timer below never searches with old props.
  const latest = useRef(find);
  useEffect(() => {
    latest.current = find;
  });
  useEffect(() => {
    if (!words) return;
    const timer = setTimeout(
      () => void latest.current(words, false),
      TYPING_MS,
    );
    return () => clearTimeout(timer);
  }, [words]);

  const none = testsFailed
    ? 'No waiting story has this title, link or id.'
    : 'No waiting story or test story has this title, link or id.';
  const said =
    message === NONE_WAITING ? (matches.length ? null : none) : message;

  const groups: ComboboxGroup[] = words
    ? [
        {
          heading: 'Waiting for review',
          options: waiting.map((s) => {
            const badge =
              s.aiCheck && aiCheckBadge(s.aiCheck.state, s.aiCheck.main);
            return {
              value: `story ${s.id}`,
              label: s.title,
              detail: badge && (
                <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
              ),
            };
          }),
        },
        {
          heading: 'Test stories',
          options: matches.map((t) => ({
            value: `testStory ${t.id}`,
            label: t.title,
            detail: (
              <StatusBadge>
                Expected {t.expected.min} to {t.expected.max}
              </StatusBadge>
            ),
          })),
        },
      ]
    : [];

  return (
    <div className="min-w-0 flex-[1_1_18rem]">
      <FieldLabel htmlFor={BOX}>Story on the map</FieldLabel>
      <Combobox
        id={BOX}
        value={typed ?? title}
        placeholder="Paste a story’s link or id, or type part of its title"
        groups={groups}
        match={words}
        message={words ? said : null}
        onValueChange={(text) => {
          setTyped(text);
          edits.current++;
          search.current++;
          if (!text.trim()) {
            setWaiting([]);
            setMessage(null);
          }
        }}
        onEnter={() => {
          if (words) void find(words, true);
        }}
        onChoose={(value) => {
          const [kind, id] = value.split(' ') as [Subject['kind'], string];
          done();
          void open({ kind, id });
        }}
        onLeave={done}
      />
    </div>
  );
}

/** Whether `err` says there is no such story. */
export const isNotFound = (err: unknown): boolean =>
  err instanceof ApiUserProblem && err.status === 404;
