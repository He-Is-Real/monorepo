import { Controller, Get, Module, Query, Res } from '@nestjs/common';
import type { ThemeCategory } from '@heisreal/story-cards';
import type { Response } from 'express';
import { collectionETag, withETag } from '../caching';
import { refuseQueryParameters } from '../stories/browse.query';
import { ThemesStore } from './themes.store';

/**
 * api-public-read.yaml, tag Themes: listThemes (themes plan v3). Reference data, a few
 * dozen themes, unpaged: highlighted themes always (one with no story yet still shows),
 * others only once a published story uses them, grouped by category. No story counts:
 * public responses carry no totals (libs/contracts/README.md).
 */
@Controller('v1/themes')
export class ThemesController {
  constructor(private readonly themes: ThemesStore) {}

  @Get()
  async listThemes(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ data: ThemeCategory[] } | undefined> {
    refuseQueryParameters(query);
    const body = { data: await this.themes.shown() };
    return withETag(res, body, collectionETag(body));
  }
}

@Module({ controllers: [ThemesController], providers: [ThemesStore] })
export class ThemesModule {}
