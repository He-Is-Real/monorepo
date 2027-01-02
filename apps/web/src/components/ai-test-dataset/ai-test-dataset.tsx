'use client';

import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { AdminAccess } from '@/components/admin/admin-access';
import type { ApiUser } from '@/lib/api-user';
import {
  Button,
  Chip,
  Heading,
  Notice,
  Quiet,
  SearchBox,
  Text,
} from '@heisreal/web-ui';
import {
  type DatasetStory,
  type Group,
  groupOf,
  GROUPS,
  isUnsaved,
} from './dataset-model';
import { COLUMNS, StoryRow } from './story-row';
import { useDataset } from './use-dataset';

/**
 * /admin/ai-test-dataset (AITD-1): every test story with the rating a good check should give it and
 * why, which Moderators and Admins change. What the AI gave one is under a cover (AITD-7).
 */
export function AiTestDataset({ apiAdminUrl }: { apiAdminUrl?: string }) {
  return (
    <AdminAccess apiAdminUrl={apiAdminUrl} min="Moderator">
      {(client) => <Dataset client={client} />}
    </AdminAccess>
  );
}

function Dataset({ client }: { client: ApiUser }) {
  const dataset = useDataset(client);
  const { stories, problem, again, work } = dataset;
  const isLosing = !!stories?.some((s) => isUnsaved(s, work[s.id]?.draft));
  // Only the browser's own "Leave site?" (closing the tab, reloading); links inside the site just
  // leave, as on the Themes page.
  useEffect(() => {
    if (!isLosing) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isLosing]);

  if (problem)
    return (
      <Notice kind="danger" role="alert" data-dataset-problem="">
        <p>{problem}</p>
        <Button type="button" wrap className="mt-3" onClick={again}>
          Try again
        </Button>
      </Notice>
    );
  if (!stories) return <Text tone="quiet">Loading the test stories…</Text>;
  if (!stories.length)
    return <Quiet>There are no test stories here yet.</Quiet>;
  return <Stories client={client} stories={stories} dataset={dataset} />;
}

type Filter = 'all' | Group | 'heldBack';
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['pass', GROUPS.pass.label],
  ['marginal', GROUPS.marginal.label],
  ['fail', GROUPS.fail.label],
  ['heldBack', 'Validation set'],
];
const isIn = (filter: Filter, story: DatasetStory) =>
  filter === 'all' ||
  (filter === 'heldBack' ? story.heldBack : groupOf(story.expected) === filter);

/** How many rows show before "Show more", and how many more it shows. */
const PAGE = 20;

function Stories({
  client,
  stories,
  dataset: { work, saved, open: getReady, type, save, reload, behind, cancel },
}: {
  client: ApiUser;
  stories: DatasetStory[];
  dataset: ReturnType<typeof useDataset>;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  /** Saved under these filters: it stays in view, whatever group its new range puts it in. */
  const [stays, setStays] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  /** The first row "Show more" adds gets focus: the button may be gone. */
  const firstNew = useRef<number | null>(null);
  useEffect(() => {
    if (firstNew.current === null) return;
    list.current
      ?.querySelectorAll<HTMLElement>('[data-dataset-open]')
      [firstNew.current]?.focus();
    firstNew.current = null;
  }, [limit]);

  const text = search.trim().toLowerCase();
  const isFiltered = text !== '' || filter !== 'all';
  const matches = stories.filter(
    (s) =>
      s.id === stays ||
      (isIn(filter, s) && s.title.toLowerCase().includes(text)),
  );
  const shown = isFiltered ? matches : matches.slice(0, limit);
  const left = matches.length - shown.length;

  const toggle = (story: string) => {
    if (openId !== story) getReady(story);
    setOpenId(openId === story ? null : story);
  };

  return (
    <div>
      <form
        role="search"
        aria-label="Find a test story"
        onSubmit={(e) => e.preventDefault()}
        className="grid gap-4"
      >
        <div>
          <Text asChild tone="normal" weight="bold">
            <label htmlFor={`${id}-search`} className="mb-1.5 block">
              Search titles
            </label>
          </Text>
          <SearchBox
            id={`${id}-search`}
            wrapperClassName="max-w-96"
            className="w-full"
            placeholder="Part of a title"
            autoComplete="off"
            maxLength={100}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setStays(null);
            }}
          />
        </div>
        <fieldset className="min-w-0">
          <Text as="legend" tone="normal" weight="bold" className="mb-1.5">
            Show
          </Text>
          <div className="flex flex-wrap gap-2">
            {FILTERS.map(([value, label]) => (
              <Chip
                key={value}
                chosen={filter === value}
                aria-pressed={filter === value}
                data-dataset-filter={value}
                onClick={() => {
                  setFilter(value);
                  setStays(null);
                }}
              >
                <span>
                  {label}{' '}
                  <Text as="span" size="inherit" tone="quiet" weight="regular">
                    {stories.filter((s) => isIn(value, s)).length}
                  </Text>
                </span>
              </Chip>
            ))}
          </div>
        </fieldset>
      </form>
      <div role="status">
        {saved && (
          <Notice
            kind="success"
            title="Saved"
            className="mt-6"
            data-dataset-saved=""
          >
            <span className="[overflow-wrap:anywhere]">
              “{saved.title}” now expects {saved.expected.min} to{' '}
              {saved.expected.max}.
            </span>
          </Notice>
        )}
      </div>
      <Heading level={2} className="sr-only" id={`${id}-list`}>
        The stories
      </Heading>
      <Text
        size="small"
        tone="quiet"
        role="status"
        className="mt-5 mb-3"
        data-dataset-count=""
      >
        {countOf(isFiltered, matches.length, stories.length)}
      </Text>
      {shown.length > 0 && (
        <div
          aria-hidden="true"
          className={`hidden pr-14 pb-2 pl-5 lg:grid ${COLUMNS}`}
        >
          {['Story', 'Expected rating', 'Note'].map((name) => (
            <Heading key={name} as="span" size="small">
              {name}
            </Heading>
          ))}
        </div>
      )}
      <ol ref={list} aria-labelledby={`${id}-list`} className="space-y-3">
        {shown.map((story) => (
          <StoryRow
            key={story.id}
            client={client}
            story={story}
            work={work[story.id]}
            isOpen={openId === story.id}
            onToggle={() => toggle(story.id)}
            actions={{
              type: (draft) => type(story.id, draft),
              save: (patch) => {
                setStays(story.id);
                void save(story, patch);
              },
              reload: () => void reload(story.id),
              behind: () => behind(story.id),
              cancel: () => {
                cancel(story.id);
                setOpenId(null);
              },
            }}
          />
        ))}
      </ol>
      {shown.length === 0 && (
        <Text size="small" tone="quiet" data-dataset-none="">
          No story matches. Clear the search or choose “All”.
        </Text>
      )}
      {left > 0 && (
        <div className="mt-6">
          <Button
            type="button"
            variant="outline"
            wrap
            onClick={() => {
              firstNew.current = shown.length;
              setLimit(limit + PAGE);
            }}
          >
            Show {Math.min(left, PAGE)} more
          </Button>
        </div>
      )}
    </div>
  );
}

const storyCount = (n: number) => (n === 1 ? '1 story' : `${n} stories`);
const countOf = (isFiltered: boolean, found: number, all: number): ReactNode =>
  isFiltered
    ? `${found} of ${storyCount(all)} ${found === 1 ? 'matches' : 'match'}.`
    : `${storyCount(all)}.`;
