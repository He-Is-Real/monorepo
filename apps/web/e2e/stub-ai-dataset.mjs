// The stub api-admin's AI Test Dataset (stub-ai-admin.mjs hands it the routes):
// `/v1/admin/rating-test-stories…`, per session, with the real one's checks and refusals. Every title,
// word and note is made-up nonsense: nothing of a real test story is ever in this repository.
//
// It holds the session's working test stories and some kept back for the final check. A session whose
// name contains:
// - `ai-many` has 100 stories with long titles, 30 of them kept back;
// - `ai-empty` has none;
// - `ai-raced` has someone else save a story just before its first save (412 `stale_version`).

const NONSENSE =
  'Purple ladders hum over the made-up pond, and no kettle answers. ';
const FORMATS = ['written', 'video', 'audio'];
/** The ones changed before the session: by someone, and by someone whose email can't be said. */
const CHANGED = {
  ts_kettle: {
    version: 3,
    changedByEmail: 'other-moderator@heisreal.today',
    changedAt: '2026-12-20T15:40:00.000Z',
  },
  ts_bridge: {
    version: 2,
    changedByEmail: null,
    changedAt: '2026-12-21T09:05:00.000Z',
  },
};
/** What the AI gave a story with saved versions, newest first: [version, main, why there is none]. */
const RATINGS = {
  ts_lantern: [
    [2, 88, null],
    [2, null, 'unavailable'],
    [1, null, 'paused'],
    [1, 60, null],
  ],
  ts_kettle: [
    [2, 24, null],
    [1, 75, null],
    [1, 26, null],
  ],
};
const MANY_RATINGS = Array.from({ length: 12 }, (_, i) => [
  12 - i,
  i % 4 === 3 ? null : 100 - i * 9,
  i % 4 === 3 ? 'paused' : null,
]);
const ratingsOf = (token, id) =>
  (token.includes('ai-many') ? MANY_RATINGS : (RATINGS[id] ?? [])).map(
    ([configVersion, main, error], i) => ({
      id: `${id}_rating_${i}`,
      at: new Date(Date.UTC(2026, 11, 28 - i, 9, 30)).toISOString(),
      configVersion,
      main,
      error,
    }),
  );
const HELD_BACK = [
  ['ts_kept_spoon', 'The spoon nobody made', 75, 100],
  ['ts_kept_ladder', 'A ladder to a pretend moon', 0, 30],
].map(([id, title, min, max]) => ({
  id,
  title,
  expected: { min, max },
  expectedNote: `A made-up note about ${title.toLowerCase()}.`,
}));
const MANY_HELD_BACK = Array.from({ length: 30 }, (_, i) => ({
  ...HELD_BACK[i % 2],
  id: `ts_kept_${i}`,
  title: `${HELD_BACK[i % 2].title}, the made-up number ${i + 1} with more words than most`,
}));

const wordsOf = (format, long) => {
  const times = long ? 12 : 2;
  return format === 'written'
    ? {
        body: Array.from({ length: times }, (_, i) =>
          `Part ${i + 1}. ${NONSENSE.repeat(3)}`.trim(),
        ).join('\n\n'),
        transcript: null,
      }
    : {
        body: null,
        transcript: Array.from({ length: times }, (_, i) => ({
          startMs: i * 14_000,
          text: `Part ${i + 1}. ${NONSENSE}`.trim(),
        })),
      };
};

/** Session → its stories, as `RatingTestStoryDetail`. */
const sessions = new Map();
function storiesOf(token, working) {
  if (!sessions.has(token)) {
    const isMany = token.includes('ai-many');
    const kept = !working.length ? [] : isMany ? MANY_HELD_BACK : HELD_BACK;
    sessions.set(
      token,
      [...working, ...kept].map((t, i) => {
        const primaryFormat = FORMATS[i % 3];
        return {
          ...t,
          primaryFormat,
          heldBack: i >= working.length,
          version: 1,
          changedByEmail: null,
          changedAt: null,
          ...CHANGED[t.id],
          ...wordsOf(primaryFormat, isMany),
        };
      }),
    );
  }
  return sessions.get(token);
}

/** The working stories as a test shows them: with the ranges and notes of today. */
export function rangesOf(token, working) {
  const now = new Map(sessions.get(token)?.map((s) => [s.id, s]));
  return working.map((t) => {
    const { expected, expectedNote } = now.get(t.id) ?? t;
    return { ...t, expected, expectedNote };
  });
}

const isScore = (n) => Number.isInteger(n) && n >= 0 && n <= 100;

/** Why a save is refused, as [pointer, code, message]; undefined when it isn't. */
function wrongWith(story, body) {
  const { expected, expectedNote, ...rest } = body ?? {};
  const [other] = Object.keys(rest);
  if (other) return [`/${other}`, 'unknown_field', 'Not a field of this.'];
  if (expected === undefined && expectedNote === undefined)
    return ['', 'required', 'A range, a note or both.'];
  if (expected !== undefined) {
    const { min, max } = { ...story.expected, ...expected };
    if (!isScore(min) || !isScore(max))
      return ['/expected', 'out_of_range', 'A whole number from 0 to 100.'];
    if (min > max)
      return [
        '/expected',
        'min_over_max',
        'The lowest can’t be above the highest.',
      ];
  }
  if (expectedNote === undefined) return undefined;
  const length = [...String(expectedNote ?? '').trim()].length;
  return !length
    ? ['/expectedNote', 'required', 'The note is required.']
    : length > 500
      ? [
          '/expectedNote',
          'too_long',
          'Keep the note to 500 characters or fewer.',
        ]
      : undefined;
}

const raced = new Set();

/** Answers a route of the dataset. `onSaved` hears which story was saved. */
export async function aiDataset(
  req,
  res,
  path,
  token,
  role,
  io,
  working,
  onSaved,
) {
  if (role === 'User')
    return io.problem(res, 403, 'Forbidden', 'role_required');
  const stories = storiesOf(token, working);
  const [, id, ratings] =
    /^\/v1\/admin\/rating-test-stories\/([^/]+)(\/ratings)?$/.exec(path) ?? [];
  if (!id)
    return io.cached(req, res, {
      data: stories.map(({ body: _, transcript: __, ...story }) => story),
    });
  const story = stories.find((s) => s.id === decodeURIComponent(id));
  if (!story) return io.problem(res, 404, 'Not found', 'not_found');
  if (ratings) {
    if (req.method !== 'GET')
      return io.problem(res, 404, 'Not found', 'not_found');
    return story.heldBack
      ? io.problem(
          res,
          403,
          'Forbidden',
          'test_story_held_back',
          'The ratings of a validation set story are never shown.',
        )
      : io.cached(req, res, { data: ratingsOf(token, story.id) });
  }
  if (req.method === 'GET') {
    const etag = `"${story.version}"`;
    res.setHeader('etag', etag);
    if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
    return io.send(res, 200, story);
  }
  if (req.method !== 'PATCH')
    return io.problem(res, 404, 'Not found', 'not_found');

  const body = await io.readJson(req);
  const save = (now, changedByEmail) => {
    Object.assign(story, {
      ...now,
      version: story.version + 1,
      changedByEmail,
      changedAt: new Date().toISOString(),
    });
    onSaved(story.id);
  };
  if (req.headers['content-type'] !== 'application/merge-patch+json')
    return io.invalid(res, '', 'content_type', 'Not a merge patch.');
  if (!req.headers['if-match'])
    return io.problem(
      res,
      428,
      'Precondition required',
      'if_match_required',
      'This command needs If-Match with the test story’s version.',
    );
  const wrong = wrongWith(story, body);
  if (wrong) return io.invalid(res, ...wrong);
  if (token.includes('ai-raced') && !raced.has(token)) {
    raced.add(token);
    save(
      { expected: { min: 5, max: 55 }, expectedNote: 'Nonsense by another.' },
      'other-moderator@heisreal.today',
    );
  }
  if (req.headers['if-match'] !== `"${story.version}"`)
    return io.problem(
      res,
      412,
      'Precondition failed',
      'stale_version',
      'Someone else changed this test story. Reload to see their changes',
    );
  save(
    {
      expected: { ...story.expected, ...body.expected },
      expectedNote: body.expectedNote?.trim() ?? story.expectedNote,
    },
    `e2e-${role.toLowerCase()}@heisreal.today`,
  );
  res.setHeader('etag', `"${story.version}"`);
  return io.send(res, 200, { id: story.id, version: story.version });
}
