'use client';

import { useRouter } from 'next/navigation';
import {
  type ReactNode,
  type MouseEvent,
  startTransition,
  useCallback,
  useEffect,
  useOptimistic,
  useRef,
  useState,
} from 'react';
import { AdminAccess, useRole } from '@/components/admin/admin-access';
import { emptyAnswer } from '@/components/admin/staff-problem';
import { type StoryFormat as Format } from '@heisreal/story-filters';
import {
  Button,
  Card,
  cn,
  headingVariants,
  Notice,
  StatusBadge,
  Tag,
  Text,
  textVariants,
} from '@heisreal/web-ui';
import { AiCheckCell } from '@/components/ai-check/ai-check-cell';
import { TextLink } from '@/components/page/text-link';
import type { ApiUser } from '@/lib/api-user';
import type { ThemeCategory } from '@/lib/browse';
import { timeByServer } from '@/lib/server-clock';
import {
  activeFilters,
  FORMAT_LABEL,
  LIST_STATES,
  type ListCounts,
  type ListFilters,
  type ListItem,
  type ListPage,
  listQuery,
  listTime,
  moderationHref,
  moderationProblem,
  SORTS,
  stateLabel,
  stateTone,
  waitingAlert,
  waitingFor,
  waitWords,
} from './moderation-api';
import { cleared, SidePanel, StateTabs } from './list-filters';

type Loaded =
  | { status: 'loading' }
  | { status: 'failed'; message: ReactNode }
  | {
      status: 'ready';
      items: ListItem[];
      next: string | null;
      /** When the page was read: the Waiting column counts from here (no live updates). */
      now: number;
      more?: ReactNode;
    };

/**
 * The rows shown, with the next page's after them. A story decided since the first page was read can
 * come again further on: it is shown once, as last read (REQ-MOD-174).
 */
function added(shown: ListItem[], next: ListItem[]): ListItem[] {
  const again = new Set(next.map((s) => s.id));
  return [...shown.filter((s) => !again.has(s.id)), ...next];
}

/**
 * /moderation (Joel 2026-11-14, Joel 2026-11-17): the
 * moderators' list of every story that isn't public, the same page for Moderators and Admins
 * (Admins also get drafts never sent). The states are tabs across the top, each with its count;
 * the search, sort, format (with counts) and theme sit in a side panel, the format and theme
 * filtering as browse does with browse's own controls (Joel 2026-11-19); the list
 * is one line per story (from 1280 px; below that, one small card each, with the panel folded
 * into "Filters and sort"). Everything the list shows is in the address. "Show more" reads the
 * next page. api-admin checks the role on every call.
 */
export function ModerationList({
  apiAdminUrl,
  categories,
  filters,
}: {
  apiAdminUrl?: string;
  categories: ThemeCategory[];
  filters: ListFilters;
}) {
  return (
    <AdminAccess apiAdminUrl={apiAdminUrl} min="Moderator">
      {(client) => (
        <Filtered client={client} categories={categories} asked={filters} />
      )}
    </AdminAccess>
  );
}

function Filtered({
  client,
  categories,
  asked,
}: {
  client: ApiUser;
  categories: ThemeCategory[];
  asked: ListFilters;
}) {
  const isAdmin = useRole() === 'Admin';
  const states = LIST_STATES.filter((s) => isAdmin || !s.admin);
  // Anything else (or drafts, to a Moderator) opens on the default.
  const filters: ListFilters = states.some((s) => s.state === asked.state)
    ? asked
    : { ...asked, state: 'pending' };
  const query = listQuery(filters).toString();

  // The choices made but not yet in the address: two quick choices both count, each navigation
  // building on the one before rather than on the address it hasn't reached yet (Codex round 1).
  // React's optimistic state, tied to each navigation's transition: shown while it is under way,
  // gone once it ends or a newer navigation takes over (Back, Forward), when the address wins
  // again (Codex, #259 round 3).
  const router = useRouter();
  const [view, setView] = useOptimistic(filters);
  const go = (next: Partial<ListFilters>) => {
    const f = { ...view, ...next };
    startTransition(() => {
      setView(f);
      router.push(moderationHref(f), { scroll: false });
    });
  };
  // A state tab or Clear filters link is a choice too (Codex round 2): a plain click goes the
  // same way, so a filter or sort chosen before its page loads builds on it. A click that opens
  // a new browser tab just follows the link.
  const follow = (f: ListFilters, e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
      return;
    e.preventDefault();
    go(f);
  };
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' });
  // The counts stay as last read until the next answer (they change when the list reloads).
  const [counts, setCounts] = useState<ListCounts | null>(null);
  const load = useRef(0);

  const page = useCallback(
    (cursor: string | null) => {
      const sp = new URLSearchParams(query);
      if (cursor) sp.set('cursor', cursor);
      return client
        .get<ListPage>(`/v1/moderation/stories?${sp}`)
        .then(({ data, reference }) => {
          if (!data) throw emptyAnswer(reference);
          return data;
        });
    },
    [client, query],
  );

  useEffect(() => {
    const mine = ++load.current;
    setLoaded({ status: 'loading' });
    page(null).then(
      (p) => {
        if (load.current !== mine) return;
        setCounts(p.counts);
        setLoaded({
          status: 'ready',
          items: p.data,
          next: p.nextCursor,
          now: timeByServer(),
        });
      },
      (err: unknown) => {
        if (load.current === mine)
          setLoaded({
            status: 'failed',
            message: moderationProblem(err, 'The stories couldn’t be loaded.'),
          });
      },
    );
  }, [page]);

  const more = () => {
    if (loaded.status !== 'ready' || !loaded.next) return;
    const mine = load.current;
    const before = loaded;
    setLoaded({ ...before, more: 'loading' });
    page(before.next).then(
      (p) => {
        if (load.current === mine)
          setLoaded({
            ...before,
            items: added(before.items, p.data),
            next: p.nextCursor,
            more: undefined,
          });
      },
      (err: unknown) => {
        if (load.current === mine)
          setLoaded({
            ...before,
            more: moderationProblem(err, 'More stories couldn’t be loaded.'),
          });
      },
    );
  };

  // The list column is never wider than 1200 px (Joel, 2026-11-17): on the widest screens the
  // panel and list together stop at 15 rem + 2.5 rem + 1200 px, centred.
  return (
    <div className="mx-auto 2xl:max-w-[calc(17.5rem+1200px)]" data-list-page="">
      <StateTabs
        filters={view}
        states={states}
        counts={counts}
        follow={follow}
      />
      <div className="mt-6 xl:grid xl:grid-cols-[13rem_minmax(0,1fr)] xl:gap-8 2xl:grid-cols-[15rem_minmax(0,1fr)] 2xl:gap-10">
        <SidePanel
          filters={view}
          categories={categories}
          counts={counts}
          go={go}
          follow={follow}
        />
        <div className="min-w-0" data-list-column="">
          <List filters={filters} loaded={loaded} more={more} follow={follow} />
        </div>
      </div>
    </div>
  );
}

function FormatIcon({ format }: { format: Format }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-surface',
        textVariants({ size: 'inherit', tone: 'quiet' }),
      )}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-3.5 fill-none stroke-current"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {format === 'video' ? (
          <path d="M8 5v14l11-7z" className="fill-current" />
        ) : format === 'audio' ? (
          <>
            <path d="M9 18V5l11-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="17" cy="16" r="3" />
          </>
        ) : (
          <path d="M5 6h14M5 10h14M5 14h14M5 18h9" />
        )}
      </svg>
    </span>
  );
}

/** Orange after 2 days and red after 7, on stories waiting for review only (AA as text, both themes). */
const ALERT = {
  late: textVariants({ size: 'inherit', tone: 'warning', weight: 'bold' }),
  // Danger words: in dark, the red lightened 25% (4.8:1 or more on every surface a row sits on).
  overdue: textVariants({ size: 'inherit', tone: 'danger', weight: 'bold' }),
} as const;

function List({
  filters,
  loaded,
  more,
  follow,
}: {
  filters: ListFilters;
  loaded: Loaded;
  more: () => void;
  follow: (to: ListFilters, e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  if (loaded.status === 'loading') {
    return <Text tone="quiet">Loading the stories…</Text>;
  }
  if (loaded.status === 'failed') {
    return (
      <Notice kind="danger" as="p" role="alert" data-moderation-error="">
        {loaded.message}
      </Notice>
    );
  }

  const label =
    LIST_STATES.find((s) => s.state === filters.state)?.label ?? filters.state;
  const sortLabel = SORTS.find((s) => s.sort === filters.sort)?.label ?? '';
  if (loaded.items.length === 0) {
    return <Empty filters={filters} follow={follow} />;
  }
  const mixed = filters.state === 'all';
  // A draft was never sent, so it never reaches the AI check.
  const checks = filters.state !== 'draft';
  const waiting = filters.state === 'pending' ? 'Waiting' : 'In this state';
  // break-word: a column is never narrower than its heading's longest word (web-ui's Tag).
  const head = cn(
    'px-2.5 py-2 [overflow-wrap:break-word]',
    headingVariants({ size: 'small' }),
  );
  // From 1280 px a table, one line per story; below, each row is a small card (title, themes and
  // the waiting time), so nothing scrolls sideways. Below 1536 px its dates wrap when they must.
  const cell = 'xl:table-cell xl:px-2.5 xl:py-3 xl:align-middle';
  return (
    <section aria-labelledby="list-heading">
      <h2 id="list-heading" className="sr-only">
        {label}, {sortLabel.toLowerCase()}
      </h2>
      <table className="block w-full border-collapse text-left xl:table">
        <thead className="sr-only xl:not-sr-only xl:table-header-group">
          <tr className="border-b border-border bg-raised">
            <th scope="col" className={head}>
              Title
            </th>
            <th scope="col" className={head}>
              State
            </th>
            {checks && (
              <th scope="col" className={head}>
                AI check
              </th>
            )}
            <th scope="col" className={head}>
              Themes
            </th>
            <th scope="col" className={`${head} 2xl:whitespace-nowrap`}>
              {waiting}
            </th>
            <th scope="col" className={head}>
              Sent
            </th>
            <th scope="col" className={`${head} 2xl:whitespace-nowrap`}>
              Last changed
            </th>
          </tr>
        </thead>
        <tbody
          className="block space-y-3 xl:table-row-group xl:space-y-0"
          data-list=""
        >
          {loaded.items.map((s) => {
            const alert = waitingAlert(s.state, s.since, loaded.now);
            return (
              <tr
                key={s.id}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 rounded-xl border border-border bg-card p-3 xl:table-row xl:rounded-none xl:border-0 xl:border-b xl:bg-transparent xl:p-0 xl:hover:bg-raised"
                data-list-item={s.id}
              >
                <td
                  className={`col-span-2 ${cell} [overflow-wrap:anywhere] xl:min-w-40 2xl:min-w-48`}
                >
                  <span className="flex items-center gap-2">
                    <FormatIcon format={s.primaryFormat} />
                    <span className="sr-only">
                      {FORMAT_LABEL[s.primaryFormat]}:{' '}
                    </span>
                    <TextLink
                      kind="standalone"
                      href={`/moderation/${encodeURIComponent(s.id)}`}
                      className="min-w-0"
                      data-list-title=""
                    >
                      {s.title}
                    </TextLink>
                  </span>
                </td>
                <td
                  // On a card, only a media problem or what it waits for shows here (the tab names
                  // the state, but on All).
                  className={`${mixed || s.mediaProblem || s.approvalWait ? '' : 'hidden'} col-span-2 ${cell} xl:w-36 2xl:w-52`}
                  data-list-state=""
                >
                  <StatusBadge
                    tone={stateTone(s.state, s.action)}
                    className={mixed ? undefined : 'hidden xl:inline-flex'}
                  >
                    {stateLabel(s.state, s.action)}
                  </StatusBadge>
                  {s.approvalWait && (
                    <Text
                      as="span"
                      size="small"
                      tone="quiet"
                      weight="bold"
                      className="block xl:mt-1"
                      data-list-wait={s.approvalWait.code}
                    >
                      {waitWords(s, s.approvalWait).line}
                    </Text>
                  )}
                  {s.mediaProblem === 'transcript_unavailable' && (
                    // TC22 B: an Admin can still approve it (REQ-MOD-160).
                    <Text
                      as="span"
                      size="small"
                      tone="quiet"
                      weight="bold"
                      className="block xl:mt-1"
                      data-list-problem="transcript_unavailable"
                    >
                      The transcript couldn’t be made: only an Admin can approve
                    </Text>
                  )}
                  {s.mediaProblem === 'ours' && (
                    // Part 1a: our own give-ups, never the person's file.
                    <Text
                      as="span"
                      size="small"
                      tone="quiet"
                      weight="bold"
                      className="block xl:mt-1"
                      data-list-problem="ours"
                    >
                      {s.state === 'pending'
                        ? 'Can’t be reviewed yet: a problem on our side'
                        : 'A problem on our side'}
                    </Text>
                  )}
                </td>
                {checks && (
                  <AiCheckCell
                    check={s.aiCheck}
                    className={`col-span-2 ${cell}`}
                  />
                )}
                <td className={`${cell} min-w-0`} data-list-themes="">
                  {s.themes.length > 0 ? (
                    <ul className="flex flex-wrap gap-1" aria-label="Themes">
                      {s.themes.map((t) => (
                        <li key={t.id} className="max-w-full">
                          {/* The widest a word may make the column; a longer one breaks. */}
                          <Tag className="xl:max-w-40 2xl:max-w-48">
                            {t.name}
                          </Tag>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Text as="span" size="small" tone="quiet">
                      No themes
                    </Text>
                  )}
                </td>
                <td
                  className={`${cell} self-start text-right whitespace-nowrap xl:text-left ${textVariants({ size: 'small' })}`}
                  data-list-waiting={alert ?? ''}
                >
                  <span className="sr-only xl:hidden">{waiting}: </span>
                  <span className={alert ? ALERT[alert] : undefined}>
                    {waitingFor(s.since, loaded.now)}
                  </span>
                </td>
                <td
                  className={`hidden ${cell} 2xl:whitespace-nowrap ${textVariants({ size: 'small' })}`}
                  data-list-sent=""
                >
                  {s.sentAt ? (
                    <time dateTime={s.sentAt}>{listTime(s.sentAt)}</time>
                  ) : (
                    <Text as="span" size="inherit" tone="quiet">
                      Never sent
                    </Text>
                  )}
                </td>
                <td
                  className={`hidden ${cell} 2xl:whitespace-nowrap ${textVariants({ size: 'small', tone: 'quiet' })}`}
                  data-list-changed=""
                >
                  <time dateTime={s.updatedAt}>{listTime(s.updatedAt)}</time>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {loaded.next && (
        <div className="mt-6 space-y-3">
          {loaded.more && loaded.more !== 'loading' && (
            <Text role="alert" tone="danger">
              {loaded.more}
            </Text>
          )}
          <Button
            type="button"
            variant="outline"
            wrap
            disabled={loaded.more === 'loading'}
            onClick={more}
          >
            {loaded.more === 'loading' ? 'Loading…' : 'Show more'}
          </Button>
        </div>
      )}
    </section>
  );
}

/** No stories: because of the filters, which it offers to clear, or at all. */
function Empty({
  filters,
  follow,
}: {
  filters: ListFilters;
  follow: (to: ListFilters, e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const filtered = activeFilters(filters) > 0;
  return (
    <Card className="p-6" data-list-empty="">
      <p>{filtered ? 'No stories match these filters.' : 'No stories here.'}</p>
      {filtered && (
        <TextLink
          kind="standalone"
          href={moderationHref(cleared(filters))}
          onClick={(e) => follow(cleared(filters), e)}
          scroll={false}
          className="mt-2"
        >
          Clear filters
        </TextLink>
      )}
    </Card>
  );
}
