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
import type { StoredDraft } from './draft-keeper';
import { runOf, type TestSet, underway } from './test-results';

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

/** What is known of one configuration (none before there is one); shown only while the page shows that one. */
interface Of<T> {
  config: string | undefined;
  is: T;
}
const ofShown = <T>(known: Of<T> | null, config: string | undefined) =>
  known && known.config === config ? known.is : null;
/** `known`, unless it is of `config`. */
const without =
  <T>(config: string | undefined) =>
  (known: Of<T> | null) =>
    known?.config === config ? null : known;

/**
 * One configuration's results on the test stories, and testing it. A test that is already on its
 * way when the page opens (this Admin left, or another started it) is watched to its end too.
 */
export function useTests(
  client: ApiUser,
  /** The configuration whose results to show; undefined before there is one. */
  config: string | undefined,
) {
  const [answer, setAnswer] = useState<Of<TestResults> | null>(null);
  const [progress, setProgress] = useState<Of<Progress> | null>(null);
  const [problem, setProblem] = useState<Of<ReactNode> | null>(null);
  /** Why the results couldn't be read at all. */
  const [unread, setUnread] = useState<ReactNode>(null);
  /** The set whose test ended while the page watched. */
  const [ended, setEnded] = useState<TestSet | null>(null);
  const [retry, setRetry] = useState(0);
  /** From the press until api-admin has said it started, whatever the page shows meanwhile. */
  const [starting, setStarting] = useState<TestSet | null>(null);
  const watching = useRef<(Of<AbortController> & { config: string }) | null>(
    null,
  );
  /** How many finished tests watching has shown: a look that began before one is older than it. */
  const finished = useRef(0);
  const showing = useRef(config);
  useEffect(() => {
    showing.current = config;
  }, [config]);
  /** A test whose start is answered once the page is left isn't watched. */
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      watching.current?.is.abort();
    };
  }, []);

  /** Looks until `set` has a finished run that `isNew`, and shows its results. */
  const watch = useCallback(
    async (id: string, set: TestSet, isNew: (run: TestRun) => boolean) => {
      watching.current?.is.abort();
      const stop = new AbortController();
      watching.current = { config: id, is: stop };
      try {
        const results = await waitForAnswer(async () => {
          const now = await read<TestResults>(client, paths.results(id));
          const run = runOf(now, set);
          if (!run || !isNew(run)) return null;
          if (!stop.signal.aborted)
            setProgress({ config: id, is: progressOf(set, run) });
          return run.finished ? now : null;
        }, stop.signal);
        if (stop.signal.aborted) return;
        if (results) {
          finished.current++;
          setAnswer({ config: id, is: results });
          setProblem(null);
          setEnded(set);
          const other = underway(results);
          if (other) return void watch(id, other, () => true);
        } else
          setProblem({
            config: id,
            is: 'No results came in 10 minutes. You can test it again.',
          });
      } catch (err) {
        if (stop.signal.aborted) return;
        setProblem({
          config: id,
          is: staffProblem(err, 'The results couldn’t be loaded.'),
        });
      }
      watching.current = null;
      setProgress(null);
    },
    [client],
  );

  useEffect(() => {
    if (!config) return;
    let gone = false;
    const before = finished.current;
    read<TestResults>(client, paths.results(config)).then(
      (results) => {
        if (gone || finished.current !== before) return;
        setAnswer({ config, is: results });
        const set = underway(results);
        const run = set && runOf(results, set);
        // Unless a press here is already watching one.
        if (watching.current) return;
        if (!set || !run) return setProgress(without(config));
        setProgress({ config, is: progressOf(set, run) });
        void watch(config, set, () => true);
      },
      (err: unknown) => {
        if (gone) return;
        setUnread(staffProblem(err, 'The results couldn’t be loaded.'));
        if (watching.current) return;
        // What was read before the page was left may be of an earlier test.
        setAnswer(without(config));
        setProgress(without(config));
      },
    );
    return () => {
      gone = true;
    };
  }, [client, config, retry, watch]);

  // The configuration shown before this one, or the page itself, is left: its test carries on without
  // this page. How far it was stays, so that no earlier test shows before its results are read again.
  useEffect(
    () => () => {
      if (watching.current?.config === config) {
        watching.current?.is.abort();
        watching.current = null;
      }
      setProblem(without(config));
      setUnread(null);
      setEnded(null);
    },
    [config],
  );

  const results = ofShown(answer, config);
  const said = ofShown(problem, config);

  /**
   * Tests the configuration `configId` gives. Until api-admin has accepted the start, or said that test
   * is running already, the results on show stay. Then `shows` has the page show that configuration, or
   * says that it doesn't. `refused` may take over why it couldn't start.
   */
  const start = async (
    set: TestSet,
    configId: () => Promise<string>,
    shows: (id: string) => boolean,
    refused: (err: unknown) => boolean,
  ) => {
    setProblem(null);
    setEnded(null);
    setStarting(set);
    const seen = runOf(results, set)?.startedAt;
    /** Waits for its results, unless the page went on: the test carries on without it. */
    const follow = (
      id: string,
      total: number | null,
      isNew: (run: TestRun) => boolean,
    ) => {
      if (left.current || !shows(id)) return false;
      setProgress({ config: id, is: startingOf(set, total) });
      void watch(id, set, isNew);
      return true;
    };
    let id: string | undefined;
    try {
      id = await configId();
      const { total, startedAt } = await ask<{
        total: number;
        startedAt: string;
      }>(client, paths.test(id), { set });
      follow(
        id,
        total,
        (run) => Date.parse(run.startedAt) >= Date.parse(startedAt),
      );
    } catch (err) {
      // Someone else started the same one: its results are the ones to wait for.
      const isGoing =
        err instanceof ApiUserProblem && err.code === 'test_run_in_progress';
      const isFollowed =
        isGoing &&
        id !== undefined &&
        follow(id, null, (run) => run.startedAt !== seen);
      if (!refused(err))
        setProblem({
          config: isFollowed ? id : showing.current,
          is: staffProblem(err, 'The test couldn’t be started.'),
        });
    }
    setStarting(null);
  };

  return {
    results,
    progress: starting ? startingOf(starting, null) : ofShown(progress, config),
    ended,
    problem: said ?? (results ? null : unread),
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
  /** What the page shows by the time a test has started. */
  const now = useRef({ words, id: tested?.id });
  useEffect(() => {
    now.current = { words, id: tested?.id };
  });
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
        configId,
        (id) => {
          if (words === null) return now.current.id === id;
          setDraft({ id, words });
          // With no changes left, the page shows the version in use.
          return now.current.words !== null;
        },
        refused,
      ),
    stories: tests.results?.data ?? NO_TESTS,
    /** The results of the draft exactly as it is on the page, if it has any. */
    ofDraft: isDrafts ? tests.results : null,
  };
}

const NO_TESTS: TestStory[] = [];
