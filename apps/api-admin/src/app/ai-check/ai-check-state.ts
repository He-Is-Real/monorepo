/** What a story's rating is worked out from (story-ratings.store.ts, RATING_FACTS). */
export interface RatingFacts {
  /** Its newest rating or failed attempt since it last entered "Waiting for review". */
  rating?: { main?: number | null; error?: string | null; at: string } | null;
  waiting: boolean;
  /** Its transcript, when it needs one and has none (fn::story::transcript_state). */
  transcript?: 'coming' | 'unavailable' | null;
  /** When its words were ready for the AI: it was sent, or its transcript was made. */
  readyAt?: string | null;
}

export type AiCheckState =
  | 'rated'
  | 'paused'
  | 'failed'
  | 'off'
  | 'waitingForTranscript'
  | 'missingTranscript'
  | 'queued';

/** No rating this long after the words were ready: the request is lost, so staff get the button. */
const LOST_MS = 10 * 60_000;

const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/**
 * What Moderators are shown in a story's "AI check". `state` is null for a story that isn't waiting
 * for review and has no rating: nothing is coming and nothing went wrong. `resumesOn` is the day the
 * month's budget starts again, while it is spent.
 */
export function aiCheckState(
  facts: RatingFacts,
  ratesStories: boolean,
  now = new Date(),
): {
  state: AiCheckState | null;
  main: number | null;
  resumesOn: string | null;
} {
  const without = (state: AiCheckState | null) => ({
    state,
    main: null,
    resumesOn: null,
  });
  const { rating } = facts;
  if (rating && !rating.error) {
    return { state: 'rated', main: rating.main ?? null, resumesOn: null };
  }
  if (rating) {
    // The budget is counted by the calendar month in UTC, so an earlier month's refusal is over.
    if (
      rating.error !== 'paused' ||
      monthOf(new Date(rating.at)) !== monthOf(now)
    ) {
      return without('failed');
    }
    const next = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
    );
    return { ...without('paused'), resumesOn: next.toISOString().slice(0, 10) };
  }
  if (!facts.waiting) return without(null);
  if (!ratesStories) return without('off');
  if (facts.transcript === 'coming') return without('waitingForTranscript');
  if (facts.transcript === 'unavailable') return without('missingTranscript');
  const ready = facts.readyAt ? Date.parse(facts.readyAt) : 0;
  return without(now.getTime() - ready < LOST_MS ? 'queued' : 'failed');
}
