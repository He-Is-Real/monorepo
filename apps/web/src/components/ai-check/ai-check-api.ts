import type { StatusTone } from '@heisreal/web-ui';
import { ratingTone } from '@heisreal/web-ui';

/** api-admin's `AiCheckState`: where a story's rating stands; null: none, and none is coming. */
export type AiCheckState =
  | 'rated'
  | 'paused'
  | 'failed'
  | 'off'
  | 'waitingForTranscript'
  | 'missingTranscript'
  | 'queued'
  | null;

/** api-admin's `AreaScore`: one area as the rating's configuration had it, and its score. */
export interface AreaScore {
  key: string;
  title: string;
  guidance: string;
  score: number;
}

/** api-admin's `StoryRatingRun`: one rating of a story, or a failed attempt (`main` is null). */
export interface RatingRun {
  id: string;
  at: string;
  configId: string;
  configVersion: number;
  main: number | null;
  error: string | null;
  areas: AreaScore[];
}

/** api-admin's `StoryAiCheck`. `runs`: newest first, those from before it was last sent too. */
export interface StoryAiCheck {
  state: AiCheckState;
  /** While `paused`: the day ratings start again ("2027-02-01"). */
  resumesOn: string | null;
  runs: RatingRun[];
}

type Badge = { tone: StatusTone; label: string };

const WITHOUT_RATING: Record<
  Exclude<NonNullable<AiCheckState>, 'rated'>,
  Badge
> = {
  waitingForTranscript: { tone: 'neutral', label: 'Waiting for transcript' },
  queued: { tone: 'neutral', label: 'Queued for AI check' },
  paused: { tone: 'neutral', label: 'Paused this month' },
  off: { tone: 'neutral', label: 'AI check is off' },
  missingTranscript: { tone: 'danger', label: 'Missing transcript' },
  failed: { tone: 'danger', label: 'Couldn’t be made' },
};

/** The badge for a story's AI check: its main rating, or why there is none. Null: nothing to say. */
export function aiCheckBadge(
  state: AiCheckState,
  main: number | null,
): Badge | null {
  if (main !== null) return { tone: ratingTone(main), label: `${main}%` };
  return state && state !== 'rated' ? WITHOUT_RATING[state] : null;
}
