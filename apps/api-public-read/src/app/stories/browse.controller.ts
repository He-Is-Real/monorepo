import { Controller, Get, Inject, Param, Query, Res } from '@nestjs/common';
import { MediaUrls, type StorySummary, toSummary } from '@heisreal/story-cards';
import type { Response } from 'express';
import { collectionETag, withETag } from '../caching';
import {
  type BrowseQuery,
  encodeCursor,
  parseBrowseQuery,
  refuseQueryParameters,
} from './browse.query';
import { SearchesStories } from './search-events';
import { isSlug, notFound } from './slug';
import { StoriesStore } from './stories.store';

export interface StoryPage {
  data: StorySummary[];
  nextCursor: string | null;
}

/** api-public-read.yaml, tag Stories: browseStories and getRelatedStories (M1). */
@Controller('v1/stories')
export class BrowseController {
  constructor(
    private readonly stories: StoriesStore,
    @Inject(MediaUrls) private readonly urls: MediaUrls,
  ) {}

  /** A search (words or themes) writes its own search event: SearchEventInterceptor. */
  @Get()
  @SearchesStories()
  async browseStories(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StoryPage | undefined> {
    const browse = parseBrowseQuery(query);
    if (browse.ids) {
      const rows = await this.stories.byIds(browse.ids);
      const page: StoryPage = {
        data: rows.map((row) => toSummary(row, this.urls)),
        nextCursor: null,
      };
      return withETag(res, page, collectionETag(page));
    }
    return this.browse(browse, res);
  }

  private async browse(
    browse: BrowseQuery,
    res: Response,
  ): Promise<StoryPage | undefined> {
    const rows = await this.stories.page(browse);
    const more = rows.length > browse.limit;
    const shown = rows.slice(0, browse.limit);
    const last = shown.at(-1);
    const page: StoryPage = {
      data: shown.map((row) => toSummary(row, this.urls)),
      nextCursor:
        more && last
          ? encodeCursor(browse, {
              key:
                browse.sort === 'relevance' ? (last.score ?? 0) : last.cursorAt,
              id: last.id,
            })
          : null,
    };
    return withETag(res, page, collectionETag(page));
  }

  @Get(':slug/related')
  async getRelatedStories(
    @Param('slug') slug: string,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: StorySummary[] } | undefined> {
    refuseQueryParameters(query);
    if (!isSlug(slug)) throw notFound();
    const related = await this.stories.related(slug);
    if (!related) throw notFound();
    const body = { data: related.map((row) => toSummary(row, this.urls)) };
    return withETag(res, body, collectionETag(body));
  }
}
