import { Inject, Injectable } from '@nestjs/common';
import {
  isPublished,
  PUBLISHED_ENTRY,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import {
  FILE_FIELDS,
  type StoredImage,
  type StoredMedia,
  SUMMARY_FIELDS,
  type SummaryRow,
} from '@heisreal/story-cards';
import { STORY_FILTERS_LET, storyFiltersWhere } from '@heisreal/story-filters';
import type { TranscriptParagraph } from '@heisreal/contracts/transcript';
import type { Surreal } from 'surrealdb';
import type { BrowseQuery } from './browse.query';
import type { StoryPublic } from './stories.controller';

// Approved stories only (isPublished), and only the published fields (its files: playback
// fields, never `processing`). The transcript of the file the story uses now (TC3, REQ-TRN-012),
// on the story page only: cards and browse never carry it.
const BY_SLUG = `
  SELECT record::id(id) AS id, slug, title, description, body, bylineName, primaryFormat,
    ${FILE_FIELDS},
    IF mediaFile != NONE { mediaFile.transcript } AS transcript,
    currentStatus.publishedAt AS publishedAt, updatedAt, version,
    (SELECT record::id(id) AS id, name FROM theme
      WHERE id IN $parent.themeRefs ORDER BY name) AS themes
  FROM story WHERE slug = $slug AND ${isPublished()} LIMIT 1;`;

// Published stories and themes, on the read-only login. Its rules let it read approved stories'
// published fields only; every query also asks for approved stories itself (isPublished,
// PUBLISHED_ENTRY), so a rule change can't widen what it lists. The query text is fixed: one variant per sort, chosen here;
// every value arrives as a bound parameter.

/**
 * Shared by every variant: the filters (the theme and format filter every story list shares,
 * libs/story-filters) and the cursor's position, bound once.
 */
const PREAMBLE = `
  ${STORY_FILTERS_LET}
  LET $at = IF $after != NONE AND $sort != 'relevance' { <datetime> $after.key };
  LET $afterId = IF $after != NONE { type::record('story', $after.id) };`;
// A theme id that isn't a theme is left out of $ths, so it filters nothing (themes plan v3).

/**
 * Newest or oldest first by publish date; the story's id breaks ties, so the order is total,
 * pages never overlap, and the "load more" cursor carries both (publishedAt, id).
 *
 * Read from the status log's (status, publishedAt) index in that order (current approved entries
 * only), filtered by the story's format and theme, until a page is full (3.2.4 stops the index
 * scan at the LIMIT; local scale test): never the whole story table. The cursor is a range
 * on publishedAt (inclusive; the cursor's own story and those before it at the same instant are
 * left out), and the page's last instant is read whole, so ties sort by id across pages too. Then
 * the story cards for that one page. Keep it one sort field and a range on it: an ORDER BY on two
 * fields sorts every matching row, and a cursor written as an OR ((a < x) OR (a = x AND id < y))
 * starts the index scan at the top.
 */
const LOG_FILTERS = `${PUBLISHED_ENTRY}
    AND ${storyFiltersWhere('story.')}`;
const byDate = (direction: 'DESC' | 'ASC') => {
  const past = direction === 'DESC' ? '<' : '>';
  const edge =
    direction === 'DESC'
      ? "d'9999-12-31T00:00:00Z'"
      : "d'0001-01-01T00:00:00Z'";
  const after = `($afterId = NONE OR publishedAt != $at OR story ${past} $afterId)`;
  return `${PREAMBLE}
  LET $from = $at ?? ${edge};
  LET $batch = SELECT story, publishedAt FROM storyStatusLog
    WHERE ${LOG_FILTERS} AND publishedAt ${past}= $from AND ${after}
    ORDER BY publishedAt ${direction} LIMIT $take;
  LET $edgeAt = IF array::len($batch) = $take { array::last($batch).publishedAt };
  -- (NONE when the batch isn't full: no row has that publishedAt.)
  LET $ties = SELECT story, publishedAt FROM storyStatusLog
    WHERE ${LOG_FILTERS} AND publishedAt = $edgeAt AND ${after};
  LET $page = SELECT * FROM array::union($batch, $ties)
    ORDER BY publishedAt ${direction}, story ${direction} LIMIT $take;
  SELECT ${SUMMARY_FIELDS} FROM $page.story WHERE ${isPublished()}
  ORDER BY publishedAt ${direction}, id ${direction};`;
};

/**
 * Search (option A, Joel 2026-11-06): storySearch holds published stories only, so drafts never
 * count towards a score; it also holds each story's format, theme ids and publishedAt (Joel,
 * 2026-11-06), so search filters, scores, sorts and pages inside it, and builds story cards for
 * one page only.
 */
const SEARCH_FILTERS = `searchText @1@ $q AND ${storyFiltersWhere()}`;
const searchByDate = (direction: 'DESC' | 'ASC') => {
  const past = direction === 'DESC' ? '<' : '>';
  return `${PREAMBLE}
  LET $page = SELECT story, publishedAt FROM storySearch
    WHERE ${SEARCH_FILTERS}
      AND ($at = NONE OR publishedAt ${past} $at
        OR (publishedAt = $at AND story ${past} $afterId))
    ORDER BY publishedAt ${direction}, story ${direction} LIMIT $take;
  SELECT ${SUMMARY_FIELDS} FROM $page.story WHERE ${isPublished()}
  ORDER BY publishedAt ${direction}, id ${direction};`;
};

/** Best BM25 score first, then id. */
const BY_RELEVANCE = `${PREAMBLE}
  LET $page = SELECT * FROM (
    SELECT story, search::score(1) AS score FROM storySearch WHERE ${SEARCH_FILTERS}
  )
  WHERE $after = NONE OR score < $after.key OR (score = $after.key AND story < $afterId)
  ORDER BY score DESC, story DESC LIMIT $take;
  LET $scores = object::from_entries($page.map(|$h| [record::id($h.story), $h.score]));
  SELECT ${SUMMARY_FIELDS}, $scores[record::id(id)] AS score FROM $page.story
  WHERE ${isPublished()}
  ORDER BY score DESC, id DESC;`;

/** Cards for these ids (`id=`), the public ones only, newest first; never more than asked. */
const BY_IDS = `
  LET $refs = $ids.map(|$i| type::record('story', $i));
  SELECT ${SUMMARY_FIELDS} FROM $refs WHERE ${isPublished()}
  ORDER BY publishedAt DESC, id DESC;`;

const QUERIES = {
  latest: byDate('DESC'),
  oldest: byDate('ASC'),
  searchLatest: searchByDate('DESC'),
  searchOldest: searchByDate('ASC'),
  relevance: BY_RELEVANCE,
};

/** The sidebar's related stories (the mockups show three). */
export const RELATED_COUNT = 3;

/**
 * Most shared themes first, then newest, then id. Without reading every story: the stories that
 * share a theme come from the story_theme_ids index, with how many they share; all of
 * those above the level that fills the sidebar are in, and that level's newest come from its
 * stories directly (a small level) or from the status log's publishedAt index, newest first,
 * until enough are found (a large one; its last instant read whole, for ties). With fewer than
 * enough sharing a theme, the newest of the rest fill it, the same way.
 */
const RELATED = `
  LET $s = (SELECT id, themeIds FROM ONLY story
    WHERE slug = $slug AND ${isPublished()} LIMIT 1);
  RETURN $s != NONE;
  -- One index scan (story_theme_ids) for every story sharing a theme, with how many it shares.
  -- (Not one query per theme in a closure: 3.2.4 uses no index there.)
  LET $g = array::flatten([IF $s = NONE { [] } ELSE {
    (SELECT id, array::len(array::intersect(themeIds, $s.themeIds)) AS shared FROM story
      WHERE themeIds CONTAINSANY $s.themeIds AND id != $s.id AND ${isPublished()})
  }]);
  LET $levels = array::sort::desc(array::distinct($g.shared));
  LET $filled = $levels.filter(|$l| array::len($g[WHERE shared >= $l]) >= ${RELATED_COUNT});
  LET $level = $filled[0];
  -- array::flatten: 3.2.4 answers an IF block's one-row array as the row itself.
  LET $above = array::flatten([IF $level = NONE { $g.id } ELSE { $g[WHERE shared > $level].id }]);
  LET $group = array::flatten([IF $level = NONE { [] } ELSE { $g[WHERE shared = $level].id }]);
  LET $need = ${RELATED_COUNT} - array::len($above);
  -- Fewer than enough share a theme: the newest of the rest fill the sidebar (shared: 0).
  LET $exclude = IF $s = NONE { [] } ELSE { array::concat($above, [$s.id]) };
  LET $in = |$r| IF $level = NONE { $r NOT IN $exclude } ELSE { $r IN $group };
  LET $newest = array::flatten([IF $need <= 0 { [] }
    ELSE IF $level != NONE AND array::len($group) <= 1000 {
      (SELECT VALUE id FROM (SELECT id, currentStatus.publishedAt AS p FROM $group)
        ORDER BY p DESC, id DESC LIMIT $need)
    } ELSE {
      LET $batch = (SELECT story, publishedAt FROM storyStatusLog
        WHERE ${PUBLISHED_ENTRY} AND $in(story)
        ORDER BY publishedAt DESC LIMIT $need);
      LET $edgeAt = array::last($batch).publishedAt;
      LET $ties = (SELECT story, publishedAt FROM storyStatusLog
        WHERE ${PUBLISHED_ENTRY} AND publishedAt = $edgeAt AND $in(story));
      (SELECT VALUE story FROM (SELECT * FROM array::union($batch, $ties)
        ORDER BY publishedAt DESC, story DESC LIMIT $need))
    }]);
  IF $s = NONE { [] } ELSE {
    SELECT ${SUMMARY_FIELDS}, array::len(array::intersect(themeIds, $s.themeIds)) AS shared
    FROM array::concat($above, $newest) WHERE ${isPublished()}
    ORDER BY shared DESC, publishedAt DESC, id DESC LIMIT ${RELATED_COUNT}
  };`;

/** One published story as read, before its links are signed. */
export type StoryRow = Omit<
  StoryPublic,
  'body' | 'bylineName' | 'media' | 'image' | 'transcript'
> & {
  body?: string;
  transcript?: TranscriptParagraph[];
  bylineName?: string;
  media?: StoredMedia[];
  image?: StoredImage;
  durationSeconds?: number;
};

/** A story card as read; `score` on a search by relevance. */
export type CardRow = SummaryRow & { score?: number };

/** The published stories' reads (api-public-read's read-only login). */
@Injectable()
export class StoriesStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** The published story with this slug, or undefined. */
  async bySlug(slug: string): Promise<StoryRow | undefined> {
    const [current] = (await runQuery(this.db, BY_SLUG, { slug })) as [
      StoryRow[],
    ];
    return current[0];
  }

  /** The public cards among these ids, newest first. */
  async byIds(ids: string[]): Promise<CardRow[]> {
    const results = await runQuery(this.db, BY_IDS, { ids });
    return (results.at(-1) ?? []) as CardRow[];
  }

  /** One page of the list, and one card more when there is a next page (`limit + 1`). */
  async page(browse: BrowseQuery): Promise<CardRow[]> {
    const results = await runQuery(this.db, queryFor(browse), {
      q: browse.q ?? undefined,
      themes: browse.themes,
      format: browse.format ?? undefined,
      sort: browse.sort,
      after: browse.after ?? undefined,
      take: browse.limit + 1,
    });
    return (results.at(-1) ?? []) as CardRow[];
  }

  /** The related stories' cards, or undefined when no published story has this slug. */
  async related(slug: string): Promise<CardRow[] | undefined> {
    const results = await runQuery(this.db, RELATED, { slug });
    // RETURN $s != NONE, then (last) the related stories.
    const found = results[1] as boolean;
    if (!found) return undefined;
    return (results.at(-1) ?? []) as CardRow[];
  }
}

function queryFor(browse: BrowseQuery): string {
  if (browse.sort === 'relevance') return QUERIES.relevance;
  if (browse.q)
    return browse.sort === 'oldest'
      ? QUERIES.searchOldest
      : QUERIES.searchLatest;
  return browse.sort === 'oldest' ? QUERIES.oldest : QUERIES.latest;
}
