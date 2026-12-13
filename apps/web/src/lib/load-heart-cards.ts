import type { StorySummary } from './browse';
import { type Answered, loadAnswered } from './load-answered';

/**
 * The cards for up to 50 hearts kept on this browser (`GET /heart-cards`, app/heart-cards/route.ts):
 * the public stories among `ids`. Read as every call to web's own routes is (lib/load-answered.ts):
 * never throws, never held behind another call. `quiet`: a restart shows nothing, for a caller that
 * says nothing when the read fails.
 */
export function loadHeartCards(
  ids: readonly string[],
  options: { quiet?: boolean } = {},
): Promise<Answered<StorySummary[]>> {
  return loadAnswered(
    `/heart-cards?${new URLSearchParams(ids.map((id) => ['id', id]))}`,
    (body) => {
      const cards = (body as { cards?: unknown } | null)?.cards;
      return Array.isArray(cards) ? (cards as StorySummary[]) : undefined;
    },
    options,
  );
}
