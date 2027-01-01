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
// - `ai-fresh` has checked no story yet;
// - `ai-many` has 20 areas with long titles.
// A rating asked for is there from the second look at it.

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
  ['ts_lantern', 'The lantern in the made-up hall', 75, 100],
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
          tested: false,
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

const full = ({ tested: _tested, ...config }) => config;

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
    /^\/v1\/admin\/rating-configs\/([^/]+)(\/checks|\/test-results)?$/.exec(
      path,
    );
  const rating = /^\/v1\/admin\/ratings\/([^/]+)$/.exec(path);
  const list = path === '/v1/admin/rating-configs';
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
  const live = newestSaved(s);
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
        .map(
          ({ id, version, at, savedByEmail, principlesVersion, tested }) => ({
            id,
            version,
            at,
            savedByEmail,
            principlesVersion,
            hasTestRun: tested,
          }),
        ),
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
        tested: false,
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
    return io.send(res, 201, { id: add({ ...words, version }).id, version });
  }
  if (!config) return refuse(404, 'not_found');
  const [, id, part] = config;
  if (get && id === 'current') {
    if (!live)
      return refuse(
        404,
        'no_configuration',
        'No AI check configuration has been saved yet.',
      );
    const used = new Set([...s.ratings.values()].map((r) => r.rating.configId));
    const draft = s.configs
      .slice(s.configs.indexOf(live))
      .filter((c) => c.version === null && used.has(c.id))
      .at(-1);
    return io.cached(req, res, {
      ...full(live),
      lastCheckedStoryId: [...s.runs.keys()].at(-1) ?? null,
      ...(admin ? { latestDraft: draft ? full(draft) : null } : {}),
    });
  }
  const found = byId(decodeURIComponent(id));
  if (!found) return refuse(404, 'not_found');
  if (get && !part) return io.cached(req, res, full(found));
  if (get && part === '/test-results')
    return io.cached(req, res, {
      run: null,
      data: TESTS.map((t) => ({
        ...t,
        rating: null,
        outcome: null,
        close: false,
      })),
      summary: {
        asExpected: 0,
        total: TESTS.length,
        goodMarkedDown: 0,
        goodTotal: 2,
        badPassed: 0,
        badOutOfRange: 0,
        badTotal: 2,
        couldntBeMade: 0,
      },
      finalCheck: null,
    });
  if (post && part === '/checks') {
    const { subject } = (await io.readJson(req)) ?? {};
    const known =
      subject?.kind === 'testStory'
        ? TESTS.some((t) => t.id === subject.id)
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
