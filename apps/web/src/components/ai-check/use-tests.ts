'use client';

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { staffProblem } from '@/components/admin/staff-problem';
import { type ApiUser, ApiUserProblem } from '@/lib/api-user';
import {
  ask,
  paths,
  read,
  type TestResults,
  type TestRun,
  type TestStory,
} from './admin-api';
import { runOf, type TestSet, underway } from './test-results';
import type { StoredDraft } from './use-stored-draft';
import { waitForAnswer } from './wait-for-answer';

/** A test on its way: how many of its stories are done. `total` is null until api-admin has said it. */
export interface Progress {
  set: TestSet;
  /** Rated, or given up on. */
  done: number;
  /** Of those, how many couldn't be made. */
  failed: number;
  total: number | null;
}

const progressOf = (set: TestSet, run: TestRun): Progress => ({
  set,
  done: run.rated + run.failed,
  failed: run.failed,
  total: run.total,
});
/** Before the first look at it. */
const startingOf = (set: TestSet, total: number | null): Progress => ({
  set,
  done: 0,
  failed: 0,
  total,
});

interface Answer {
  /** The configuration the results are of. */
  config: string;
  results: TestResults;
}

/**
 * One configuration's results on the test stories, and testing it. A test that is already on its
 * way when the page opens (this Admin left, or another started it) is watched to its end too.
 */
export function useTests(
  client: ApiUser,
  /** The configuration whose results to show; undefined before there is one. */
  config: string | undefined,
) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [problem, setProblem] = useState<ReactNode>(null);
  /** Why the results couldn't be read at all. */
  const [unread, setUnread] = useState<ReactNode>(null);
  /** The set whose test ended while the page watched. */
  const [ended, setEnded] = useState<TestSet | null>(null);
  const [retry, setRetry] = useState(0);
  /** From the press until api-admin has said it started, whatever the page shows meanwhile. */
  const [starting, setStarting] = useState<TestSet | null>(null);
  const watching = useRef<AbortController | null>(null);
  const showing = useRef(config);
  useEffect(() => {
    showing.current = config;
    // Once the page is left it shows none: a test whose start is answered after that isn't watched.
    return () => {
      showing.current = undefined;
    };
  }, [config]);

  /** Looks until `set` has a finished run that `isNew`, and shows its results. */
  const watch = useCallback(
    async (id: string, set: TestSet, isNew: (run: TestRun) => boolean) => {
      watching.current?.abort();
      const stop = new AbortController();
      watching.current = stop;
      try {
        const results = await waitForAnswer(async () => {
          const now = await read<TestResults>(client, paths.results(id));
          const run = runOf(now, set);
          if (!run || !isNew(run)) return null;
          if (!stop.signal.aborted) setProgress(progressOf(set, run));
          return run.finished ? now : null;
        }, stop.signal);
        if (stop.signal.aborted) return;
        if (results) {
          setAnswer({ config: id, results });
          setProblem(null);
          setEnded(set);
          const other = underway(results);
          if (other) return void watch(id, other, () => true);
        } else
          setProblem('No results came in 10 minutes. You can test it again.');
      } catch (err) {
        if (stop.signal.aborted) return;
        setProblem(staffProblem(err, 'The results couldn’t be loaded.'));
      }
      watching.current = null;
      setProgress(null);
    },
    [client],
  );

  useEffect(() => {
    if (!config) return;
    let gone = false;
    read<TestResults>(client, paths.results(config)).then(
      (results) => {
        if (gone) return;
        setAnswer({ config, results });
        const set = underway(results);
        const run = set && runOf(results, set);
        // Unless a press here is already watching one.
        if (!set || !run || watching.current) return;
        setProgress(progressOf(set, run));
        void watch(config, set, () => true);
      },
      (err: unknown) =>
        !gone &&
        setUnread(staffProblem(err, 'The results couldn’t be loaded.')),
    );
    return () => {
      gone = true;
    };
  }, [client, config, retry, watch]);

  // Another configuration's test carries on without this page.
  useEffect(
    () => () => {
      watching.current?.abort();
      watching.current = null;
      setProgress(null);
      setProblem(null);
      setUnread(null);
      setEnded(null);
    },
    [config],
  );

  const results = answer && answer.config === config ? answer.results : null;

  /** Tests the configuration `configId` gives. `refused` may take over why it couldn't start. */
  const start = async (
    set: TestSet,
    configId: () => Promise<string>,
    refused: (err: unknown) => boolean,
  ) => {
    setProblem(null);
    setEnded(null);
    setStarting(set);
    const seen = runOf(results, set)?.startedAt;
    let isNew = (run: TestRun) => run.startedAt !== seen;
    let id: string | undefined;
    try {
      id = await configId();
      const { total, startedAt } = await ask<{
        total: number;
        startedAt: string;
      }>(client, paths.test(id), { set });
      isNew = (run) => Date.parse(run.startedAt) >= Date.parse(startedAt);
      if (showing.current === id) setProgress(startingOf(set, total));
    } catch (err) {
      if (!refused(err))
        setProblem(staffProblem(err, 'The test couldn’t be started.'));
      const going =
        err instanceof ApiUserProblem && err.code === 'test_run_in_progress';
      // Someone else started the same one: its results are the ones to wait for.
      if (!going || !id) return setStarting(null);
      if (showing.current === id) setProgress(startingOf(set, null));
    }
    setStarting(null);
    // The page went on to another configuration: the test carries on without it.
    if (showing.current === id) void watch(id, set, isNew);
  };

  return {
    results,
    progress: starting ? startingOf(starting, null) : progress,
    ended,
    problem: problem ?? (results ? null : unread),
    /** Why there are no results, and no test stories for the map's search; null once there are. */
    unread: results ? null : unread,
    start,
    again: () => {
      setProblem(null);
      setUnread(null);
      setRetry((n) => n + 1);
    },
  };
}

/** The configuration whose results show. */
export interface Tested {
  id: string;
  /** Null: an Admin's draft. */
  version: number | null;
  /** The draft has other words now than when it was stored. */
  stale: boolean;
}

/**
 * The results the page shows: while there are changes, those of the draft tested last, which stay as
 * later words are stored as newer drafts; else the version's in use.
 */
export function useShownTests(
  client: ApiUser,
  saved: { id: string; version: number } | null,
  /** The draft the page opened with. */
  first: StoredDraft | null,
  /** The words on the page; null while they are the version's in use. */
  words: string | null,
) {
  const [draft, setDraft] = useState(first);
  const tested: Tested | null =
    words !== null && draft
      ? { id: draft.id, version: null, stale: draft.words !== words }
      : saved && { id: saved.id, version: saved.version, stale: false };
  const tests = useTests(client, tested?.id);
  const isDrafts = tested?.version === null && !tested.stale;
  return {
    tests,
    tested,
    /** Tests the configuration `configId` gives, and shows its results from then on. */
    startTest: (
      set: TestSet,
      configId: () => Promise<string>,
      refused: (err: unknown) => boolean,
    ) =>
      tests.start(
        set,
        async () => {
          const id = await configId();
          if (words !== null) setDraft({ id, words });
          return id;
        },
        refused,
      ),
    stories: tests.results?.data ?? NO_TESTS,
    /** The results of the draft exactly as it is on the page, if it has any. */
    ofDraft: isDrafts ? tests.results : null,
  };
}

const NO_TESTS: TestStory[] = [];
