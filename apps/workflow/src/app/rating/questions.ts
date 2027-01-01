import type { RatedStory, RatingConfig } from './rating.store';
import { fields } from './rating-job';

/**
 * What the AI is asked about one story and how its answer becomes a rating. Everything about the
 * shape of a question or an answer is here (https://openrouter.ai/docs, "Decisions";
 * https://docs.typesafe.ai/primitives/score).
 */

/** What each fifth of the scale means, lowest first (AIM-4). The AI sees the words, not numbers. */
const LEVELS = [
  'Clearly fails',
  'Mostly fails',
  'Unclear or mixed',
  'Mostly passes',
  'Clearly passes',
];
const TOP_LEVEL = LEVELS.length - 1;

/** Only the endpoint that keeps nothing, and never another one when it is down. */
const PROVIDER = { only: ['typesafe/zdr'], allow_fallbacks: false, zdr: true };

/** One request: the story once, and one question per area. */
export const requestFor = (
  release: string,
  story: RatedStory,
  config: RatingConfig,
) => ({
  model: release,
  state: { title: story.title, themes: story.themes, words: story.words },
  questions: Object.fromEntries(
    config.areas.map((area) => [
      area.key,
      {
        type: 'score',
        instructions: {
          task: config.systemPrompt,
          area: area.title,
          guidance: area.guidance,
        },
        criteria: LEVELS,
      },
    ]),
  ),
  provider: PROVIDER,
});
export type RatingRequest = ReturnType<typeof requestFor>;

export interface Scores {
  /** The lowest area: our own sum, never asked of the AI (AIM-3). */
  main: number;
  /** Area key to score, whole numbers 0 to 100. */
  areaScores: Record<string, number>;
}

/**
 * The scores in an answer to `request`, or why there are none. Never some of them: another release's
 * answer, part of the story read, or one area without a proper score makes the whole answer useless.
 */
export function scoresIn(
  answer: unknown,
  request: RatingRequest,
): Scores | 'wrong_model' | 'bad_answer' {
  const { model, answers, truncated } = fields(answer);
  if (typeof model === 'string' && model !== request.model) {
    return 'wrong_model';
  }
  const keys = Object.keys(request.questions);
  if (model === undefined || truncated === true || keys.length === 0) {
    return 'bad_answer';
  }
  const areaScores: Record<string, number> = {};
  for (const key of keys) {
    const { type, score } = fields(fields(answers)[key]);
    if (type !== 'score' || !onTheScale(score)) return 'bad_answer';
    areaScores[key] = Math.round((score * 100) / TOP_LEVEL);
  }
  return { main: Math.min(...Object.values(areaScores)), areaScores };
}

const onTheScale = (score: unknown): score is number =>
  typeof score === 'number' && score >= 0 && score <= TOP_LEVEL;
