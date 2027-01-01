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
import {
  comparedWith,
  listsOf,
  outcomeBadges,
  type Shown,
} from './test-results';
import type { Tested } from './use-tests';

const startedAt = (run: TestRun) =>
  `${savedAt(run.startedAt)} · ${run.total} stories`;

/** The newest test's counts and lists, beside an earlier version's. */
export function TestCard({
  client,
  results: { run, data, summary },
  name,
  tested,
  versions,
}: {
  client: ApiUser;
  results: TestResults;
  name: string;
  tested: Tested;
  versions: ConfigVersion[];
}) {
  const id = useId();
  const others = versions.filter((v) => v.hasTestRun && v.id !== tested.id);
  // The newest one until another is chosen; '' compares with nothing.
  const [picked, setPicked] = useState<string | null>(null);
  const other = others.find((v) => v.id === (picked ?? others[0]?.id));
  const compared = useComparison(client, run ? other?.id : undefined);
  if (!run)
    return (
      <Quiet data-tests-none="">
        {tested.version === null
          ? 'This draft has not been tested yet.'
          : `Version ${tested.version} has not been tested yet.`}
      </Quiet>
    );
  const before = other && compared.results;
  return (
    <Card className="p-4 sm:p-5" data-tests-results="">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <Heading level={3}>Test of {name}</Heading>
          <Text size="small" tone="quiet">
            {startedAt(run)}
          </Text>
          {tested.stale && (
            <Text size="small" tone="warning" data-tests-stale="">
              You have changed the draft since this test.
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
                onValueChange={setPicked}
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
          comparedWith(
            summary.asExpected,
            before.summary.asExpected,
            other.version,
          )
        }
      />
      {compared.problem && (
        <Text size="small" tone="danger" role="alert" className="mt-3">
          {compared.problem}
        </Text>
      )}
      <Lists
        id={id}
        data={data}
        other={before ? { version: other.version, data: before.data } : null}
      />
    </Card>
  );
}

interface Comparison {
  config: string;
  results?: TestResults;
  problem?: ReactNode;
}

/** Another version's results, once read; a failure is said, and the page goes on without them. */
function useComparison(
  client: ApiUser,
  config: string | undefined,
): Partial<Comparison> {
  const [answer, setAnswer] = useState<Comparison | null>(null);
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
  return config && answer?.config === config ? answer : {};
}

/** The counts as tiles. */
function Stats({ summary: s, more }: { summary: TestSummary; more?: string }) {
  const tiles: [string, string, string?][] = [
    [`${s.asExpected} of ${s.total}`, 'as expected', more],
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
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-tests-counts="">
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
}: {
  check: NonNullable<TestResults['finalCheck']>;
  name: string;
}) {
  return (
    <Card className="mt-4 p-4 sm:p-5" data-final-check="">
      <Heading level={3}>Final check of {name}</Heading>
      <Text size="small" tone="quiet" className="mb-4">
        {startedAt(run)}
      </Text>
      <Stats summary={summary} />
      <Text size="small" tone="quiet" className="mt-4">
        Only the counts are shown. Seeing which stories were wrong would let the
        configuration be fitted to them.
      </Text>
    </Card>
  );
}
