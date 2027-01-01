import { emptyAnswer } from '@/components/admin/staff-problem';
import type { ApiUser, CommandOptions } from '@/lib/api-user';
import type { AreaScore } from './ai-check-api';

/** api-admin's `RatingArea`: one thing the AI scores. */
export type Area = Omit<AreaScore, 'score'>;

/** api-admin's `RatingConfig`: a saved version, or a draft (`version: null`). */
export interface RatingConfig {
  id: string;
  version: number | null;
  at: string;
  savedByEmail: string | null;
  principlesVersion: number;
  systemPrompt: string;
  areas: Area[];
}

/** api-admin's `CurrentRatingConfig`. `latestDraft` comes to Admins only. */
export interface CurrentConfig extends RatingConfig {
  version: number;
  lastCheckedStoryId: string | null;
  latestDraft?: RatingConfig | null;
}

/** api-admin's `RatingConfigListItem`. */
export interface ConfigVersion {
  id: string;
  version: number;
  at: string;
  savedByEmail: string | null;
  principlesVersion: number;
  hasTestRun: boolean;
}

export interface ConfigVersions {
  data: ConfigVersion[];
  nextCursor: string | null;
}

export const isVersions = (v: unknown): v is ConfigVersions =>
  typeof v === 'object' && v !== null && 'nextCursor' in v;

/** api-admin's `RatingError`; null when the rating was made. */
export type RatingError = string | null;

/** What every rating says, whatever it is of: api-admin's `Rating`, a story's run or a test story's. */
export interface Scores {
  id: string;
  at: string;
  /** The lowest area's score; null when the rating failed. */
  main: number | null;
  error: RatingError;
  areas: AreaScore[];
}

/** One rating as its own route gives it; `configVersion` is null for a draft's. */
export interface Rating extends Scores {
  configVersion: number | null;
}

/** Why a rating has no scores: this month's money is spent, or it failed. */
export const failedWords = (error: RatingError): string =>
  error === 'paused'
    ? 'The AI check is paused: this month’s budget is spent.'
    : 'The rating couldn’t be made.';

/** api-admin's `RatingTestStory`. */
export interface TestStory {
  id: string;
  title: string;
  expected: { min: number; max: number };
  expectedNote: string;
  rating: Scores | null;
  outcome:
    'asExpected' | 'markedDown' | 'passedByMistake' | 'outOfRange' | null;
  close: boolean;
}

/** api-admin's `RatingTestRun`: one press of "Test" or "Final check". */
export interface TestRun {
  startedAt: string;
  total: number;
  rated: number;
  failed: number;
  finished: boolean;
}

/** api-admin's `RatingTestSummary`. */
export interface TestSummary {
  asExpected: number;
  total: number;
  goodMarkedDown: number;
  goodTotal: number;
  badPassed: number;
  badOutOfRange: number;
  badTotal: number;
  couldntBeMade: number;
}

/** api-admin's `RatingTestResults`: one configuration's newest test and final check. */
export interface TestResults {
  run: TestRun | null;
  /** How many of the working stories had their range or note saved since that run started. */
  changedSinceRun: number;
  data: TestStory[];
  summary: TestSummary;
  /** Counts only, never which stories (AITS-8). */
  finalCheck: { run: TestRun; summary: TestSummary } | null;
}

/** What the map shows: a story, or a test story. */
export interface Subject {
  kind: 'story' | 'testStory';
  id: string;
}

/** An answer's data, or an error when it held none. */
export async function read<T>(client: ApiUser, path: string): Promise<T> {
  const { data, reference } = await client.get<T>(path);
  if (!data) throw emptyAnswer(reference);
  return data;
}

/** A command's answer, or an error when it held none. */
export async function ask<T>(
  client: ApiUser,
  path: string,
  body?: unknown,
  options?: Pick<CommandOptions, 'keepalive' | 'signal'>,
): Promise<T> {
  const { data, reference } = await client.command<T>(path, {
    method: 'POST',
    body,
    ...options,
  });
  if (!data) throw emptyAnswer(reference);
  return data;
}

const CONFIGS = '/v1/admin/rating-configs';
export const paths = {
  configs: CONFIGS,
  current: `${CONFIGS}/current`,
  versions: (cursor: string | null) =>
    `${CONFIGS}?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
  check: (config: string) => `${CONFIGS}/${encodeURIComponent(config)}/checks`,
  test: (config: string) => `${CONFIGS}/${encodeURIComponent(config)}/test-run`,
  rating: (id: string) => `/v1/admin/ratings/${encodeURIComponent(id)}`,
  results: (config: string) =>
    `${CONFIGS}/${encodeURIComponent(config)}/test-results`,
  story: (id: string) => `/v1/moderation/stories/${encodeURIComponent(id)}`,
};

/** "31 Dec 2026, 11:20" (UK time). */
export const savedAt = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/London',
  }).format(new Date(iso));
