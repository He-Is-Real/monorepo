// The AI check in the stub api-admin's moderation answers (stub-api-user.mjs). It is off, as it is
// everywhere, except for a session whose name has `ai-check`: then each waiting story below is in one
// of its states, and the others are rated. A rating asked for ("Check again") is there from the second
// time the story is read after it. Areas, guidance and scores are made up.
import { randomUUID } from 'node:crypto';

const area = (n, words, score) => ({
  key: `area-${n}`,
  title: `Area ${words}`,
  guidance: `Blue ${words} lamps, or a kettle that hums.\nNever a ladder in spring.`,
  score,
});
/** A run from its main rating: the third area is the lowest. */
const run = (id, at, configVersion, main) => ({
  id,
  at,
  configId: `config-${configVersion}`,
  configVersion,
  main,
  error: null,
  areas: [
    area(1, 'one', 100),
    area(2, 'two with a longer name than most', Math.max(main, 60)),
    area(3, 'three', main),
  ],
});
const failed = (id, at, error = 'unavailable') => ({
  ...run(id, at, 5, 0),
  main: null,
  error,
  areas: [],
});
const at = (day, time) => `2026-11-${day}T${time}:00.000Z`;

/** Waiting stories by id: their state, and their runs, newest first. */
const STATES = {
  mod_video: {
    state: 'rated',
    runs: [
      run('run-3', at('04', '10:14'), 5, 35),
      run('run-2', at('04', '10:11'), 5, 60),
      run('run-1', at('03', '09:40'), 4, 100),
    ],
  },
  mod_written: { state: 'queued' },
  mod_processing: { state: 'missingTranscript' },
  mod_long_title: {
    state: 'failed',
    runs: [failed('run-f', at('04', '08:30'))],
  },
  mod_wait_05: { state: 'paused', resumesOn: '2026-12-01' },
  mod_wait_06: {
    state: 'rated',
    runs: [
      run('run-6', at('04', '08:00'), 5, 0),
      run('run-5', at('03', '08:00'), 4, 55),
    ],
  },
  // A lost request: no attempt to show.
  mod_wait_07: { state: 'failed' },
  // Sent again: its only rating is from before.
  mod_wait_08: {
    state: 'queued',
    runs: [run('run-8', '2026-10-20T08:00:00.000Z', 3, 80)],
  },
  mod_wait_09: { state: 'off' },
  mod_transcribing: { state: 'waitingForTranscript' },
};

/** Session and story → the runs asked for here, newest first, and how often it was read since. */
const asked = new Map();
const key = (token, id) => `${token} ${id}`;
const on = (token) => token.includes('ai-check');
const sends = (token) => on(token) && !token.includes('ai-check-off');

/**
 * `GET /v1/admin/ai-check`. A session whose name has `ai-check-off` has ratings from before, and only
 * test stories are sent: a page that reads the wrong one of the two shows it.
 */
export const aiSwitchOf = (token) => ({
  ratesSubmittedStories: sends(token),
  ratesTestStories: on(token),
});

/** A story's `StoryAiCheck`. `read`: the story is being opened, which brings a rating closer. */
export function aiCheckOf(token, story, read = false) {
  const waiting = story.status === 'pending' && story.statusLog.length > 0;
  if (!on(token) || !waiting)
    return { state: waiting ? 'off' : null, resumesOn: null, runs: [] };
  const given = STATES[story.id] ?? {
    state: 'rated',
    runs: [run(`run-${story.id}`, at('04', '07:00'), 5, 85)],
  };
  const mine = asked.get(key(token, story.id)) ?? [];
  if (read) for (const a of mine) a.reads++;
  const made = mine.filter((a) => a.reads > 1).map((a) => a.run);
  return {
    state: made.length ? 'rated' : given.state,
    resumesOn: made.length ? null : (given.resumesOn ?? null),
    runs: [...made, ...(given.runs ?? [])],
  };
}

/** The same for its row in the list. */
export function aiCheckRow(token, story) {
  const { state, runs } = aiCheckOf(token, story);
  return { state, main: state === 'rated' ? runs[0].main : null };
}

/** `POST /v1/moderation/stories/{id}/ai-check`: the id of the rating to come, or why there is none. */
export function checkAgain(token, story) {
  if (!sends(token))
    return { code: 'ai_check_off', detail: 'The AI check is off.' };
  const id = `run-${randomUUID()}`;
  const k = key(token, story.id);
  asked.set(k, [
    { run: run(id, new Date().toISOString(), 5, 78), reads: 0 },
    ...(asked.get(k) ?? []),
  ]);
  return { ratingId: id };
}
