'use client';

import { type ReactNode, useEffect, useId, useState } from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import type { ApiUser } from '@/lib/api-user';
import {
  Card,
  Disclosure,
  Field,
  FieldLabel,
  Heading,
  Quiet,
  RatingBar,
  RatingScore,
  Select,
  StatusBadge,
  Tabs,
  tabId,
  Text,
} from '@heisreal/web-ui';
import {
  type ConfigVersion,
  failedWords,
  paths,
  read,
  savedAt,
  type TestResults,
  type TestRun,
  type TestStory,
  type TestSummary,
} from './admin-api';
import { DraftChanged } from './draft-changed';
import {
  comparedWith,
  listsOf,
  outcomeBadges,
  type Shown,
} from './test-results';
import type { Tested } from './use-tests';

const startedAt = (run: TestRun) =>
  `${savedAt(run.startedAt)} · ${run.total} stories`;

/** The newest test of one configuration, or why there is nothing of it to show. */
export function TestCard({
  results: { run, changedSinceRun, data, summary },
  tested,
  ...props
}: Omit<
  Parameters<typeof Finished>[0],
  'run' | 'changed' | 'data' | 'summary'
> & {
  results: TestResults;
}) {
  if (!run)
    return (
      <Quiet data-tests-none="">
        {tested.version === null
          ? 'This draft has not been tested yet.'
          : `Version ${tested.version} has not been tested yet.`}
      </Quiet>
    );
  if (!run.finished) return <Unfinished what="The test" />;
  return (
    <Finished
      run={run}
      changed={changedSinceRun}
      data={data}
      summary={summary}
      tested={tested}
      {...props}
    />
  );
}

/** A finished test's counts and lists, beside an earlier version's. */
function Finished({
  run,
  changed,
  data,
  summary,
  name,
  tested,
  compared: { others, other, pick, before, note },
}: {
  run: TestRun;
  /** How many of its stories were saved since it started. */
  changed: number;
  data: TestStory[];
  summary: TestSummary;
  name: string;
  tested: Tested;
  compared: ReturnType<typeof useCompared>;
}) {
  const id = useId();
  return (
    <Card className="p-4 sm:p-5" data-tests-results="">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <Heading level={3}>Test of {name}</Heading>
          <Text size="small" tone="quiet">
            {startedAt(run)}
          </Text>
          {tested.stale && <DraftChanged />}
          {changed > 0 && (
            <Text size="small" tone="quiet" data-tests-ranges="">
              Judged by today’s ranges.{' '}
              {changed === 1
                ? '1 test story was'
                : `${changed} test stories were`}{' '}
              changed since this test ran.
            </Text>
          )}
        </div>
        {others.length > 0 && (
          <div className="w-full sm:w-48">
            <Field id={`${id}-compare`}>
              <FieldLabel>Compare with</FieldLabel>
              <Select
                wrapperClassName="w-full"
                value={other?.id ?? ''}
                onValueChange={pick}
                options={[
                  ...others.map((v) => ({
                    value: v.id,
                    label: `Version ${v.version}`,
                  })),
                  { value: '', label: 'Nothing' },
                ]}
              />
            </Field>
          </div>
        )}
      </div>
      <Stats
        summary={summary}
        more={
          before &&
          comparedWith(summary.asExpected, before.asExpected, before.version)
        }
      />
      {note}
      <Lists id={id} data={data} other={before ?? null} />
    </Card>
  );
}

/** A run still going that the page isn't following: its counts so far would read as its result. */
const Unfinished = ({ what }: { what: string }) => (
  <Quiet className="mt-4" data-tests-unfinished="">
    {what} has not finished yet.
  </Quiet>
);

/** The other tested versions, and the finished test of the one to compare with. */
export function useCompared(
  client: ApiUser,
  versions: ConfigVersion[],
  tested: Tested,
) {
  const others = versions.filter((v) => v.hasTestRun && v.id !== tested.id);
  // The newest one until another is chosen; '' compares with nothing.
  const [picked, pick] = useState<string | null>(null);
  const other = others.find((v) => v.id === (picked ?? others[0]?.id));
  return { others, other, pick, ...useComparison(client, other) };
}

/** An earlier version's finished test. */
interface Before {
  version: number;
  asExpected: number;
  data: TestStory[];
}

/**
 * The finished test of `other` to compare with. `isRead`: the first one asked for has answered, or there
 * is none to ask for. `note` says why there is no finished test: it couldn't be read, or is still
 * going; the page goes on without it.
 */
function useComparison(
  client: ApiUser,
  other: ConfigVersion | undefined,
): { isRead: boolean; before?: Before; note?: ReactNode } {
  const [answer, setAnswer] = useState<{
    config: string;
    results?: TestResults;
    problem?: ReactNode;
  } | null>(null);
  const config = other?.id;
  useEffect(() => {
    if (!config) return;
    let gone = false;
    read<TestResults>(client, paths.results(config)).then(
      (results) => !gone && setAnswer({ config, results }),
      (err: unknown) =>
        !gone &&
        setAnswer({
          config,
          problem: staffProblem(err, 'The earlier test couldn’t be loaded.'),
        }),
    );
    return () => {
      gone = true;
    };
  }, [client, config]);
  const isRead = !other || answer !== null;
  if (!other || answer?.config !== other.id) return { isRead };
  const { results, problem } = answer;
  if (!results)
    return {
      isRead,
      note: (
        <Text size="small" tone="danger" role="alert" className="mt-3">
          {problem}
        </Text>
      ),
    };
  const { version } = other;
  if (!results.run?.finished)
    return {
      isRead,
      note: (
        <Text size="small" tone="quiet" className="mt-3">
          The test of version {version} has not finished yet.
        </Text>
      ),
    };
  const { asExpected } = results.summary;
  return { isRead, before: { version, asExpected, data: results.data } };
}

/** The counts as tiles. */
function Stats({ summary: s, more }: { summary: TestSummary; more?: string }) {
  const tiles: [string, string, string?][] = [
    [`${s.asExpected} of ${s.total}`, 'as expected', more],
    // With the first it makes the total. The kinds below may not: a good story can be rated too high.
    [`${s.total - s.asExpected} of ${s.total}`, 'not as expected'],
    [`${s.goodMarkedDown} of ${s.goodTotal}`, 'good stories marked down'],
    [`${s.badPassed} of ${s.badTotal}`, 'bad stories passed'],
    [
      `${s.badOutOfRange} of ${s.badTotal}`,
      'bad stories out of expected range',
    ],
  ];
  if (s.couldntBeMade > 0)
    tiles.push([`${s.couldntBeMade} of ${s.total}`, 'couldn’t be made']);
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-tests-counts="">
      {tiles.map(([count, label, extra]) => (
        <li key={label} className="rounded-xl bg-surface p-3">
          <Text size="intro" weight="bold">
            {count}
          </Text>
          <Text size="small" tone="quiet">
            {label}
          </Text>
          {extra && (
            <Text
              size="small"
              weight="bold"
              tone={extra.includes(' more ') ? 'success' : 'normal'}
            >
              {extra}
            </Text>
          )}
        </li>
      ))}
    </ul>
  );
}

const EMPTY: Record<Shown, string> = {
  missed: 'Every story is as expected.',
  changed: 'No story’s result changed.',
  all: 'There are no test stories.',
};

/** The working stories, as tabs: those not as expected, those that changed, all. */
function Lists({
  id,
  data,
  other,
}: {
  id: string;
  data: TestStory[];
  other: { version: number; data: TestStory[] } | null;
}) {
  const [chosen, setChosen] = useState<Shown>('missed');
  const lists = listsOf(data, other?.data ?? null);
  // "Changed" goes with the test compared with.
  const shown = chosen === 'changed' && !other ? 'missed' : chosen;
  return (
    <>
      <Tabs
        label="Which test stories"
        idBase={id}
        panelId={`${id}-panel`}
        value={shown}
        onValueChange={setChosen}
        className="mt-5"
        items={[
          {
            value: 'missed',
            label: `Not as expected (${lists.missed.length})`,
          },
          ...(other
            ? [
                {
                  value: 'changed' as const,
                  label: `Changed since version ${other.version} (${lists.changed.length})`,
                },
              ]
            : []),
          { value: 'all', label: `All (${lists.all.length})` },
        ]}
      />
      <div
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={tabId(id, shown)}
        data-tests-list={shown}
      >
        {lists[shown].length ? (
          <ol className="divide-y divide-border">
            {lists[shown].map((story) => (
              <Row key={story.id} story={story} />
            ))}
          </ol>
        ) : (
          <Text tone="quiet" className="mt-4">
            {EMPTY[shown]}
          </Text>
        )}
      </div>
    </>
  );
}

/** One story: what we expect, what the AI gave, and its areas. */
function Row({ story }: { story: TestStory }) {
  const { expected, rating } = story;
  return (
    <li className="py-4" data-test-story={story.id}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <Heading
          level={4}
          className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]"
        >
          {story.title}
        </Heading>
        <span className="flex flex-wrap gap-1.5">
          {outcomeBadges(story).map(({ tone, label }) => (
            <StatusBadge key={label} tone={tone}>
              {label}
            </StatusBadge>
          ))}
        </span>
      </div>
      <Text size="small" tone="quiet" className="mt-1">
        Expected{' '}
        <Text as="b" size="inherit" tone="normal" weight="bold">
          {expected.min} to {expected.max}
        </Text>
        {typeof rating?.main === 'number' ? (
          <>
            {' '}
            · AI gave{' '}
            <Text as="b" size="inherit" tone="normal" weight="bold">
              {rating.main}
            </Text>
          </>
        ) : (
          ` · ${failedWords(rating?.error ?? null)}`
        )}
      </Text>
      <Text size="small" tone="quiet" className="mt-1">
        {story.expectedNote}
      </Text>
      {!!rating?.areas.length && (
        <Disclosure summary="See the areas" className="mt-1">
          <ul aria-label="Rating per area" className="space-y-2">
            {rating.areas.map((area) => (
              <li
                key={area.key}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_2.5rem]"
              >
                <Text as="span" size="small" className="min-w-0">
                  {area.title}
                </Text>{' '}
                <RatingBar
                  rating={area.score}
                  className="order-last col-span-2 sm:order-none sm:col-span-1"
                />
                <RatingScore rating={area.score} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </li>
  );
}

/** The final check: counts, and why there is no more. */
export function FinalCheckCard({
  check: { run, summary },
  name,
  stale,
}: {
  check: NonNullable<TestResults['finalCheck']>;
  name: string;
  /** The draft has other words now than those checked. */
  stale: boolean;
}) {
  if (!run.finished) return <Unfinished what="The final check" />;
  return (
    <Card className="mt-4 p-4 sm:p-5" data-final-check="">
      <Heading level={3}>Final check of {name}</Heading>
      <Text size="small" tone="quiet">
        {startedAt(run)}
      </Text>
      {stale && <DraftChanged />}
      <div className="mt-4">
        <Stats summary={summary} />
      </div>
      <Text size="small" tone="quiet" className="mt-4">
        Only the counts are shown. Seeing which stories were wrong would let the
        configuration be fitted to them.
      </Text>
    </Card>
  );
}
