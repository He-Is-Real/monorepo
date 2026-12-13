import type { NextRequest } from 'next/server';
import { MAX_IDS, STORY_ID, storyCardsByIds } from '@/lib/browse';
import { StoriesUnavailableError } from '@/lib/public-stories';
import { routeAnswer } from '@/lib/route-answers';

/**
 * `GET /heart-cards?id=…&id=…`: the cards for hearts kept on this browser (M2), the public stories
 * among those ids, as `{ cards: StorySummary[] }`: the Favourites list signed out, and the prompt
 * that offers them to the account signed in (lib/load-heart-cards.ts). web's server reads them from
 * api-public-read like every other card, and sees a list of story ids and nothing else: no login,
 * no person. A plain GET rather than a server action, so a call with no answer never holds Try
 * again behind it (lib/load-answered.ts). Anyone can call it, so its input is checked again here:
 * 1 to 50 story ids, or a 400. Cards the API doesn't give are a 503, naming the restart's estimate
 * when the database is restarting.
 */
export async function GET(request: NextRequest) {
  const ids = request.nextUrl.searchParams.getAll('id');
  if (
    ids.length === 0 ||
    ids.length > MAX_IDS ||
    !ids.every((id) => STORY_ID.test(id))
  )
    return routeAnswer.badRequest();
  try {
    return routeAnswer.json({ cards: await storyCardsByIds(ids) });
  } catch (err) {
    if (err instanceof StoriesUnavailableError)
      return routeAnswer.unavailable(err.restartingSeconds);
    throw err;
  }
}
