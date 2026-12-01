import type { NextRequest } from 'next/server';
import { browseStories } from '@/lib/browse';
import { sanitizeFilters, toBrowseParams } from '@/lib/browse-query';
import { StoriesUnavailableError } from '@/lib/public-stories';

/** The API's own cursor limit (browse.query.ts, CURSOR_MAX_CHARS). */
const CURSOR_MAX_CHARS = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * `GET /more-stories?<browse's filters>&cursor=…`: browse's next page as JSON (`StoryPage`),
 * which web's server reads from api-public-read like every other page: the browser never calls
 * the API for stories, and only the filters and cursor reach it (D32). A plain GET rather than a
 * server action: Next runs server actions one at a time, so one with no answer would hold Try
 * again behind it, while this request is cancelled when the browser gives up, and so is its call
 * to the API (`request.signal`). Anyone can call it, so its input is checked again here: no cursor
 * or one too long is a 400; a page the API doesn't give (it is down, or refuses a cursor from
 * other filters) is a 503. The browser shows either as the generic message.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const cursor = sp.get('cursor');
  if (!cursor || cursor.length > CURSOR_MAX_CHARS)
    return new Response(null, { status: 400, headers: NO_STORE });
  const filters = sanitizeFilters({
    q: sp.get('q') ?? undefined,
    theme: sp.getAll('theme'),
    format: sp.get('format') ?? undefined,
    sort: sp.get('sort') ?? undefined,
  });
  try {
    const page = await browseStories(toBrowseParams(filters, cursor), {
      signal: request.signal,
    });
    return Response.json(page, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof StoriesUnavailableError)
      return new Response(null, { status: 503, headers: NO_STORE });
    throw err;
  }
}
