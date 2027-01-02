// The stub api-admin's AI check (stub-api-user.mjs hands it the routes): `/v1/admin/rating-configs…`,
// `/v1/admin/ratings/{id}`, whether the check is on and "Check again" on a story, per session, with
// the real one's checks and refusals. Every title, prompt and guidance here is made up: nothing of a
// real configuration is ever in this repository.
//
// A session whose name contains:
// - `ai-none` has no configuration yet (404 `no_configuration`);
// - `ai-off` has the check switched off (409 `ai_check_off`);
// - `ai-tests-only` has it on for test stories, and off for submitted ones;
// - `ai-raced` has another Admin save a version just before its first save (409 `configuration_changed`);
// - `ai-overtaken` has another Admin save a version just before its second look at the one in use;
// - `ai-fresh` has checked no story yet;
// - `ai-many` has 20 areas with long titles, and 70 working test stories;
// - `ai-untested` has tested no version, `ai-empty` has no test stories;
// - `ai-clash` has another Admin start the same test just before its first one (409 `test_run_in_progress`).
// The AI Test Dataset is stub-ai-dataset.mjs; what is saved there is what a test is judged by here.
// A test shows from the second look at its configuration's results, and is finished at the third.
// A rating asked for is there from the second look at it.

import { aiDataset, rangesOf } from './stub-ai-dataset.mjs';

const AT = (hour) => new Date(Date.UTC(2026, 11, 28, hour)).toISOString();
const GUIDANCE = 'Blue lamps hum. A made-up line that asks for nothing. ';
const area = (n, title = `Area ${n}`) => ({
  key: `area-${n.toLowerCase().replace(/\W+/g, '-')}`,
  title,
  guidance: GUIDANCE.repeat(2).trim(),
});
const AREAS = [area('one'), area('two'), area('three')];
const MANY = Array.from({ length: 20 }, (_, i) =>
  area(`number ${i + 1}`, `Area number ${i + 1} with a long made-up title`),
);
const PROMPT =
  'Seven paper boats cross a made-up pond.\n\nNothing here tells an AI anything.';

/** The working test stories, as the contract's `RatingTestStory` but for what a test gives. */
const TESTS = [
  // Good, and the AI can still give it more than we expect.
  ['ts_lantern', 'The lantern in the made-up hall', 75, 90],
  ['ts_kettle', 'A kettle that never was', 0, 24],
  ['ts_bridge', 'Bridge of nonsense', 31, 74],
  ['ts_waiting', 'Waiting for a pretend bus', 75, 100],
].map(([id, title, min, max]) => ({
  id,
  title,
  primaryFormat: 'written',
  expected: { min, max },
  expectedNote: `A made-up note about ${title.toLowerCase()}.`,
}));

/** The `ai-many` sessions' 70: the same few over and over, with long titles. */
const MANY_TESTS = Array.from({ length: 70 }, (_, i) => ({
  ...TESTS[i % 4],
  id: `ts_many_${i}`,
  title: `${TESTS[i % 4].title}, the made-up number ${i + 1} with more words than most`,
}));
const testsOf = (token) =>
  token.includes('ai-empty')
    ? []
    : token.includes('ai-many')
      ? MANY_TESTS
      : TESTS;
/** The stories kept back: only ever a number here. */
const HELD_BACK = 30;

/** What each configuration gives the working stories, in turn. Null: it couldn't be made. */
const MAINS = { 1: [60, 81, 22, 73], 2: [100, 81, 50, 73] };
const DRAFT_MAINS = [100, 10, 50, null];

/** A configuration's results on `stories`, as `RatingTestResults` has them. */
function resultsOf(config, stories, run) {
  const mains = MAINS[config.version] ?? DRAFT_MAINS;
  const data = stories.map((t, i) => {
    const main = run?.finished ? mains[i % mains.length] : undefined;
    const { min, max } = t.expected;
    if (main === undefined || main === null)
      return {
        ...t,
        rating:
          main === null
            ? {
                id: `${config.id}_${t.id}`,
                at: run.startedAt,
                main,
                error: 'unavailable',
                areas: [],
              }
            : null,
        outcome: null,
        close: false,
      };
    const { id, at, error, areas } = ratingOf(
      `${config.id}_${t.id}`,
      config,
      [100, main],
      run.startedAt,
    );
    const miss = main < min ? min - main : Math.max(main - max, 0);
    const outcome = !miss
      ? 'asExpected'
      : min >= 75 && main < min
        ? 'markedDown'
        : min < 75 && main >= 75
          ? 'passedByMistake'
          : 'outOfRange';
    return {
      ...t,
      rating: { id, at, main, error, areas },
      outcome,
      close: miss > 0 && miss <= 5,
    };
  });
  const count = (outcome, of = data) =>
    of.filter((t) => t.outcome === outcome).length;
  const good = stories.filter((t) => t.expected.min >= 75).length;
  return {
    data,
    summary: {
      asExpected: count('asExpected'),
      total: data.length,
      goodMarkedDown: count('markedDown'),
      goodTotal: good,
      badPassed: count('passedByMistake'),
      badOutOfRange: count(
        'outOfRange',
        data.filter((t) => t.expected.min < 75),
      ),
      badTotal: data.length - good,
      couldntBeMade: run?.finished ? count(null) : 0,
    },
  };
}

/**
 * A configuration's run of one set: `null` until its second look, half done then, finished after.
 * `failed`: how many of its ratings couldn't be made, the first ones in.
 */
function runNow(kept, total, failed = 0) {
  if (!kept) return null;
  if (!kept.finished && ++kept.looks >= 3) kept.finished = true;
  if (!kept.finished && kept.looks < 2) return null;
  return {
    startedAt: kept.startedAt,
    total,
    rated: (kept.finished ? total : Math.floor(total / 2)) - failed,
    failed,
    finished: !!kept.finished,
  };
}

/** Session → its configurations (oldest first), the ratings asked for, and each story's runs. */
const sessions = new Map();
function stateOf(token) {
  if (!sessions.has(token)) {
    const areas = token.includes('ai-many') ? MANY : AREAS;
    const configs = token.includes('ai-none')
      ? []
      : [1, 2].map((version) => ({
          id: `config_${version}`,
          version,
          at: AT(version),
          savedByEmail: 'e2e-admin@heisreal.today',
          principlesVersion: 1,
          systemPrompt: version === 1 ? 'An older made-up prompt.' : PROMPT,
          areas,
          model: 'made-up-1',
          runs: token.includes('ai-untested')
            ? {}
            : { working: { startedAt: AT(version), finished: true } },
        }));
    sessions.set(token, {
      configs,
      ratings: new Map(),
      runs: new Map(
        configs.length && !token.includes('ai-fresh')
          ? [
              [
                'mod_written',
                [ratingOf('rating_first', configs[1], [90, 62, 35])],
              ],
            ]
          : [],
      ),
      raced: false,
      currentLooks: 0,
      next: 0,
    });
  }
  return sessions.get(token);
}

const newestSaved = (s) => s.configs.filter((c) => c.version !== null).at(-1);

/** A rating's shared fields: each area's score in turn, and the lowest as the main one. */
function ratingOf(id, config, scores, at = AT(3)) {
  const areas = config.areas.map((a, i) => ({
    ...a,
    score: scores[i % scores.length],
  }));
  return {
    id,
    at,
    configId: config.id,
    configVersion: config.version,
    main: Math.min(...areas.map((a) => a.score)),
    error: null,
    areas,
  };
}

/** Whether the session has opened the AI check page: its stories are checked here from then on. */
export const hasAiAdmin = (token) => sessions.has(token);

/** `GET /v1/admin/ai-check`, for a session named as above; undefined to leave the stub's own. */
export function adminAiSwitchOf(token) {
  if (!/-ai-(?!check)/.test(token)) return undefined;
  const ratesTestStories = !token.includes('ai-off');
  return {
    ratesSubmittedStories: ratesTestStories && !token.includes('ai-tests-only'),
    ratesTestStories,
  };
}
const sends = (token, kind) =>
  adminAiSwitchOf(token)?.[
    kind === 'story' ? 'ratesSubmittedStories' : 'ratesTestStories'
  ] ?? true;

/** A story's `aiCheck` for this session's review page and list, or undefined to leave the stub's own. */
export function adminAiCheckOf(token, id) {
  const runs = sessions.get(token)?.runs.get(id);
  return runs?.length
    ? { state: runs[0].error ? 'failed' : 'rated', resumesOn: null, runs }
    : undefined;
}

/** Same words, whatever the configuration's id. */
const wordsOf = ({ systemPrompt, areas, principlesVersion }) =>
  JSON.stringify([systemPrompt, areas, principlesVersion]);

/** A new area gets a key from its title, as the real one makes it. */
const withKeys = (areas) =>
  areas.map(({ key, title, guidance }) => ({
    key: key ?? title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    title,
    guidance,
  }));

const full = ({ runs: _runs, ...config }) => config;

/**
 * Answers an AI check route; false when the path isn't one. `io` is the stub's own answering:
 * `cached`, `send`, `problem`, `invalid`, `readJson`; `knows(id)` whether a story was ever sent.
 */
export async function aiAdmin(req, res, url, token, role, io) {
  const path = url.pathname;
  const get = req.method === 'GET';
  const post = req.method === 'POST';
  const again = /^\/v1\/moderation\/stories\/([^/]+)\/ai-check$/.exec(path);
  const config =
    /^\/v1\/admin\/rating-configs\/([^/]+)(\/checks|\/test-run|\/test-results)?$/.exec(
      path,
    );
  const rating = /^\/v1\/admin\/ratings\/([^/]+)$/.exec(path);
  const list = path === '/v1/admin/rating-configs';
  if (path.startsWith('/v1/admin/rating-test-stories'))
    return aiDataset(req, res, path, token, role, io, testsOf(token), (id) => {
      // A version's test counts the stories saved since it ran.
      for (const { runs } of stateOf(token).configs)
        if (runs.working) (runs.working.changed ??= new Set()).add(id);
    });
  if (!again && !config && !rating && !list) return false;

  const admin = role === 'Admin';
  const refuse = (status, code, detail) =>
    io.problem(
      res,
      status,
      status === 404 ? 'Not found' : 'Conflict',
      code,
      detail,
    );
  if (role === 'User' || (post && !again && !admin))
    return io.problem(res, 403, 'Forbidden', 'role_required');
  const s = stateOf(token);
  let live = newestSaved(s);
  const byId = (id) =>
    s.configs.find((c) => c.id === id && (c.version !== null || admin));
  /** Asks for a rating: what it will say, and whether the story's own page gets it. */
  const ask = (subject, from, counts) => {
    if (!sends(token, subject.kind))
      return refuse(409, 'ai_check_off', 'The AI check is off.');
    const ratingId = `rating_${++s.next}`;
    s.ratings.set(ratingId, {
      looks: 0,
      counts,
      rating: {
        ...ratingOf(
          ratingId,
          from,
          from.version === null ? [91, 84, 76] : [88, 70, 41],
          AT(5),
        ),
        subject,
      },
    });
    return io.send(res, 202, { ratingId });
  };

  if (again && post) {
    const id = decodeURIComponent(again[1]);
    if (!io.knows(id)) return refuse(404, 'not_found');
    if (sends(token, 'story') && !live)
      return refuse(
        409,
        'no_configuration',
        'No AI check configuration has been saved yet.',
      );
    return ask({ kind: 'story', id }, live, true);
  }
  if (rating && get) {
    const asked = s.ratings.get(decodeURIComponent(rating[1]));
    if (!asked || ++asked.looks < 2) return refuse(404, 'not_found');
    if (asked.rating.configVersion === null && !admin)
      return refuse(404, 'not_found');
    if (asked.looks === 2 && asked.counts) {
      const { subject, ...run } = asked.rating;
      s.runs.set(subject.id, [run, ...(s.runs.get(subject.id) ?? [])]);
    }
    return io.cached(req, res, asked.rating);
  }
  if (list && get)
    return io.cached(req, res, {
      data: s.configs
        .filter((c) => c.version !== null)
        .reverse()
        .map(({ id, version, at, savedByEmail, principlesVersion, runs }) => ({
          id,
          version,
          at,
          savedByEmail,
          principlesVersion,
          hasTestRun: !!runs.working?.finished,
        })),
      nextCursor: null,
    });
  if (list && post) {
    const body = (await io.readJson(req)) ?? {};
    const { version } = body;
    if (!body.systemPrompt?.trim())
      return io.invalid(
        res,
        '/systemPrompt',
        'required',
        'The prompt is required.',
      );
    if (!body.areas?.length)
      return io.invalid(res, '/areas', 'invalid_areas', '1 to 20 areas.');
    const words = {
      systemPrompt: body.systemPrompt,
      areas: withKeys(body.areas),
      principlesVersion: body.principlesVersion,
    };
    const add = (made) => {
      const saved = {
        id: `config_${s.configs.length + 1}`,
        at: new Date().toISOString(),
        savedByEmail: 'e2e-admin@heisreal.today',
        model: 'made-up-1',
        runs: {},
        ...made,
      };
      s.configs.push(saved);
      return saved;
    };
    if (version === null) {
      const draft = s.configs.filter((c) => c.version === null).at(-1);
      if (draft && wordsOf(draft) === wordsOf(words))
        return io.send(res, 200, { id: draft.id, version: null });
      return io.send(res, 201, { id: add({ ...words, version }).id, version });
    }
    if (token.includes('ai-raced') && !s.raced) {
      s.raced = true;
      add({
        ...words,
        areas: [...live.areas, area('of another Admin')],
        systemPrompt: live.systemPrompt,
        version: live.version + 1,
        savedByEmail: 'other-admin@heisreal.today',
      });
    }
    if (version !== (newestSaved(s)?.version ?? 0) + 1)
      return refuse(
        409,
        'configuration_changed',
        'Another version was saved meanwhile: reload, then make your changes again.',
      );
    // A tested draft saved unchanged keeps its results.
    const draft = s.configs.find(
      (c) => c.version === null && wordsOf(c) === wordsOf(words),
    );
    const made = { ...words, version, ...(draft && { runs: draft.runs }) };
    return io.send(res, 201, { id: add(made).id, version });
  }
  if (!config) return refuse(404, 'not_found');
  const [, id, part] = config;
  if (get && id === 'current') {
    if (token.includes('ai-overtaken') && ++s.currentLooks === 2) {
      live = {
        ...live,
        id: `config_${s.configs.length + 1}`,
        version: live.version + 1,
        at: new Date().toISOString(),
        savedByEmail: 'other-admin@heisreal.today',
        systemPrompt: 'Another Admin’s made-up prompt.',
        runs: {},
      };
      s.configs.push(live);
    }
    if (!live)
      return refuse(
        404,
        'no_configuration',
        'No AI check configuration has been saved yet.',
      );
    const draft = s.configs
      .slice(s.configs.indexOf(live))
      .filter((c) => c.version === null)
      .at(-1);
    return io.cached(req, res, {
      ...full(live),
      lastCheckedStoryId: [...s.runs.keys()].at(-1) ?? null,
      ...(admin ? { latestDraft: draft ? full(draft) : null } : {}),
    });
  }
  const found = byId(decodeURIComponent(id));
  if (!found) return refuse(404, 'not_found');
  if (post && part === '/test-run') {
    const { set } = (await io.readJson(req)) ?? {};
    if (!sends(token, 'testStory'))
      return refuse(409, 'ai_check_off', 'The AI check is off.');
    const kept = found.runs[set];
    const going = kept && !kept.finished;
    const clash = token.includes('ai-clash') && !s.clashed;
    if (!going)
      found.runs[set] = { startedAt: new Date().toISOString(), looks: 0 };
    if (going || clash) {
      s.clashed = true;
      return refuse(
        409,
        'test_run_in_progress',
        'This test is already running.',
      );
    }
    return io.send(res, 202, {
      startedAt: found.runs[set].startedAt,
      total: set === 'working' ? testsOf(token).length : HELD_BACK,
    });
  }
  if (get && !part) return io.cached(req, res, full(found));
  if (get && part === '/test-results') {
    const stories = rangesOf(token, testsOf(token));
    const lost = MAINS[found.version] ? 0 : 1;
    const run = runNow(found.runs.working, stories.length, lost);
    const held = runNow(found.runs.heldBack, HELD_BACK);
    return io.cached(req, res, {
      run,
      changedSinceRun: run
        ? stories.filter((t) => found.runs.working.changed?.has(t.id)).length
        : 0,
      ...resultsOf(found, stories, run),
      finalCheck: held && {
        run: held,
        summary: {
          asExpected: 25,
          total: HELD_BACK,
          goodMarkedDown: 2,
          goodTotal: 15,
          badPassed: 2,
          badOutOfRange: 1,
          badTotal: 15,
          couldntBeMade: 0,
        },
      },
    });
  }
  if (post && part === '/checks') {
    const { subject } = (await io.readJson(req)) ?? {};
    const known =
      subject?.kind === 'testStory'
        ? testsOf(token).some((t) => t.id === subject.id)
        : io.knows(subject?.id);
    if (!known) return refuse(404, 'not_found');
    if (found.version !== null && found !== live)
      return refuse(
        409,
        'not_current',
        'An earlier version can’t be checked: use the version in use, or a draft.',
      );
    return ask(
      subject,
      found,
      subject.kind === 'story' && found.version !== null,
    );
  }
  return refuse(404, 'not_found');
}
