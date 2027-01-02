'use client';

import type { ReactNode } from 'react';
import type { ApiUser } from '@/lib/api-user';
import {
  Button,
  Card,
  Heading,
  Notice,
  Quiet,
  Text,
  TextLink,
} from '@heisreal/web-ui';
import { type ConfigVersion, isVersions, type TestResults } from './admin-api';
import { FinalCheckCard, TestCard, useCompared } from './test-cards';
import type { TestSet } from './test-results';
import type { AiSwitch } from './use-ai-switch';
import type { Progress, Tested, useTests } from './use-tests';

/** How many stories are kept back for the final check, until one says it itself (AITS-8). */
const HELD_BACK = 30;

/**
 * How the configuration does on the private test stories (AITS-13): an Admin tests the one on the
 * page, draft or saved; everyone here reads the counts and each working story's result. Of the stories
 * kept back for the final check there are only counts (AITS-8).
 */
export function TestStories({
  tested,
  ...props
}: Omit<Parameters<typeof Section>[0], 'tested'> & {
  /** Null before anything was saved or stored: there is nothing to test. */
  tested: Tested | null;
}) {
  return tested && <Section key={tested.id} tested={tested} {...props} />;
}

function Section({
  client,
  tests: { results, progress, ended, problem, again },
  tested,
  next,
  draft,
  versions,
  aiSwitch,
  isReady,
  onTest,
}: {
  client: ApiUser;
  tests: ReturnType<typeof useTests>;
  tested: Tested;
  /** The title's version, which a draft becomes. */
  next: number;
  /** Something on the page isn't saved: a test is of the draft. */
  draft: boolean;
  /** Every saved version, once read. */
  versions: unknown;
  /** What is sent to the AI now; undefined until it is known. */
  aiSwitch: AiSwitch | undefined;
  /** Everything else that has a say in where the results are, and how long, is known. */
  isReady: boolean;
  /** Null for a Moderator. */
  onTest: ((set: TestSet) => void) | null;
}) {
  const none = results?.data.length === 0;
  return (
    <section id="test-stories" aria-labelledby="test-stories-heading">
      <Heading level={2} id="test-stories-heading" className="mb-3">
        Test stories
      </Heading>
      {results && !none && (
        <Intro
          working={results.data.length}
          held={results.finalCheck?.run.total ?? HELD_BACK}
          what={draft ? 'the draft' : `version ${tested.version}`}
          busy={progress !== null}
          sent={aiSwitch?.ratesTestStories}
          onTest={onTest}
        />
      )}
      <Problem problem={problem} again={results ? null : again} />
      {progress && <Waiting progress={progress} canLeave={!!onTest} />}
      {/* Apart from the bar, whose every step would be read out with all its words. */}
      <p role="status" className="sr-only">
        {announced(progress, ended)}
      </p>
      {none && <Quiet>There are no test stories here yet.</Quiet>}
      {results && !none && (
        <Results
          client={client}
          results={results}
          hidden={progress?.set}
          tested={tested}
          next={next}
          versions={isVersions(versions) ? versions.data : []}
          isReady={isReady}
        />
      )}
    </section>
  );
}

const NAMES: Record<TestSet, string> = {
  working: 'The test',
  heldBack: 'The final check',
};

/** What screen readers hear: that a test has started, and that it has ended. */
const announced = (progress: Progress | null, ended: TestSet | null) =>
  [
    ended && `${NAMES[ended]} has finished.`,
    progress && progress.total !== null && `${NAMES[progress.set]} is running.`,
  ]
    .filter(Boolean)
    .join(' ');

/** What went wrong, or that the results are on their way; `again`, while there are none, reads them once more. */
function Problem({
  problem,
  again,
}: {
  problem: ReactNode;
  again: (() => void) | null;
}) {
  if (!problem) return again && <Text tone="quiet">Loading the results…</Text>;
  return (
    <Notice kind="danger" role="alert" className="mb-4" data-tests-problem="">
      <p>{problem}</p>
      {again && (
        <Button type="button" wrap className="mt-3" onClick={again}>
          Try again
        </Button>
      )}
    </Notice>
  );
}

/** What the test stories are, and an Admin's two buttons. */
function Intro({
  working,
  held,
  what,
  busy,
  sent,
  onTest,
}: {
  working: number;
  held: number;
  /** What a press tests: "the draft", "version 4". */
  what: string;
  busy: boolean;
  /** Whether test stories are sent to the AI now; undefined until it is known. */
  sent: boolean | undefined;
  onTest: ((set: TestSet) => void) | null;
}) {
  return (
    <>
      <Text tone="quiet" className="mb-4">
        {working + held} private stories, each with the rating we expect. Half
        should pass, half should not. {onTest ? 'Work' : 'Admins work'} with{' '}
        {working} of them, then run the final check on the {held} kept back.
      </Text>
      {onTest && (
        <div className="mb-4 flex flex-wrap gap-3">
          <Button
            type="button"
            wrap
            disabled={busy || !sent}
            onClick={() => onTest('working')}
            className="w-full sm:w-auto"
          >
            Test {what} on {working} test stories
          </Button>
          <Button
            type="button"
            variant="outline"
            wrap
            disabled={busy || !sent}
            onClick={() => onTest('heldBack')}
            className="w-full sm:w-auto"
          >
            Final check on {held}
          </Button>
          {sent === false && (
            <Text
              size="small"
              tone="quiet"
              className="w-full"
              data-tests-off=""
            >
              The AI check is off.
            </Text>
          )}
        </div>
      )}
    </>
  );
}

/** The newest test and final check, but for the one being made again. */
function Results({
  client,
  results,
  hidden,
  tested,
  next,
  versions,
  isReady,
}: {
  client: ApiUser;
  results: TestResults;
  hidden: TestSet | undefined;
  tested: Tested;
  next: number;
  versions: ConfigVersion[];
  isReady: boolean;
}) {
  const compared = useCompared(client, versions, tested);
  const name =
    tested.version === null
      ? `the version ${next} draft`
      : `version ${tested.version}`;
  // Shown once, whole: each part that came later would move what is being read.
  if (!isReady || !compared.isRead)
    return <Text tone="quiet">Loading the results…</Text>;
  return (
    <>
      {hidden !== 'working' && (
        <TestCard
          results={results}
          name={name}
          tested={tested}
          compared={compared}
        />
      )}
      {results.finalCheck && hidden !== 'heldBack' && (
        <FinalCheckCard
          check={results.finalCheck}
          name={name}
          stale={tested.stale}
        />
      )}
    </>
  );
}

/** A test on its way. */
function Waiting({
  progress: { set, done, failed, total },
  canLeave,
}: {
  progress: Progress;
  canLeave: boolean;
}) {
  const what = NAMES[set];
  return (
    <Card className="mb-4 p-4 sm:p-5" data-tests-progress={set}>
      <Text weight="bold">
        {total === null
          ? `${what} is starting…`
          : `${what} is running: ${done} of ${total} stories checked${failed ? `, ${failed} couldn’t be made` : ''}`}
      </Text>
      <div
        role="progressbar"
        aria-label="Stories checked"
        aria-valuemin={0}
        // Without them it says it is busy, not how far it is: that isn't known yet.
        aria-valuemax={total ?? undefined}
        aria-valuenow={total === null ? undefined : done}
        className="my-3 h-3 overflow-hidden rounded-full bg-surface"
      >
        <div
          className="h-full bg-brand transition-[width] motion-reduce:transition-none"
          style={{ width: `${total ? (done / total) * 100 : 0}%` }}
        />
      </div>
      {canLeave && (
        <Text size="small" tone="quiet">
          You can leave this page. The test carries on, and the results will be
          here.
        </Text>
      )}
    </Card>
  );
}

/** The save bar's line on how the draft did; `results` is null when its words have no test. */
export function LastTest({ results }: { results: TestResults | null }) {
  if (!results?.run?.finished) return 'This draft has not been tested.';
  const { asExpected, total } = results.summary;
  return (
    <>
      Last test of this draft:{' '}
      <TextLink href="#test-stories">
        {asExpected} of {total} as expected
      </TextLink>
    </>
  );
}
