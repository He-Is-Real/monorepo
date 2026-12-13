import type { NextRequest } from 'next/server';
import { playerSrc } from '@/components/stories/story-media';
import { getPublicStory, StoriesUnavailableError } from '@/lib/public-stories';
import { routeAnswer } from '@/lib/route-answers';

/**
 * `GET /card-player?slug=…`: a card's player link, signed on demand (card playback, REQ-BRW-030 in
 * docs/product/behaviour/browse.md), as `{ src }`. Browse and home cards never carry one, so links
 * are signed only for stories someone chose to play. web's server reads the story from
 * api-public-read like the story page does, and the link is the one that page would show, with
 * autoplay on: the browser asks only when someone presses play. Never kept.
 *
 * A plain GET rather than a server action, so a call with no answer never holds the next press
 * behind it (lib/load-answered.ts). A story that has gone (hidden, taken down to edit, deleted) or
 * a slug that isn't one is a 404; a story the API doesn't give, or one with no player, a 503,
 * naming the restart's estimate when the database is restarting.
 */
export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get('slug');
  if (!slug) return routeAnswer.notFound();
  try {
    const result = await getPublicStory(slug);
    if (result.kind === 'not_found') return routeAnswer.notFound();
    const url = result.story.media?.[0]?.playbackUrl;
    const src = url ? playerSrc(url, { autoplay: true }) : null;
    return src ? routeAnswer.json({ src }) : routeAnswer.unavailable();
  } catch (err) {
    if (err instanceof StoriesUnavailableError)
      return routeAnswer.unavailable(err.restartingSeconds);
    throw err;
  }
}
