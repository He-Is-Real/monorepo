'use server';

import {
  MAX_IDS,
  STORY_ID,
  storyCardsByIds,
  type StorySummary,
} from '@/lib/browse';
import { StoriesUnavailableError } from '@/lib/public-stories';

/**
 * The cards for hearts kept on a device (M2): the public stories among `ids`, from
 * api-public-read like every other card. Only the prompt that offers them to the account reads
 * them here, quietly (device-hearts-prompt.tsx); the Favourites list reads `GET /heart-cards`
 * (app/heart-cards/route.ts), so a call with no answer can say so. web's server sees a list of story ids and nothing
 * else: no login, no person. Anyone can call a server action, so the input is checked
 * again here: at most 50 story ids.
 */
export async function deviceHeartCards(
  ids: unknown,
): Promise<{ ok: true; cards: StorySummary[] } | { ok: false }> {
  if (
    !Array.isArray(ids) ||
    ids.length > MAX_IDS ||
    !ids.every((id) => typeof id === 'string' && STORY_ID.test(id))
  )
    return { ok: false };
  try {
    return { ok: true, cards: await storyCardsByIds(ids as string[]) };
  } catch (err) {
    if (err instanceof StoriesUnavailableError) return { ok: false };
    throw err;
  }
}
