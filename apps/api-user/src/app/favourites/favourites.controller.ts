import {
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Module,
  Param,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { retryOnConflict } from '@heisreal/database';
import { ifNoneMatches, weakETag } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import { MediaUrls } from '@heisreal/story-cards';
import type { Request, Response } from 'express';
import { parseFavouritesQuery, RECORD_ID } from './favourites.query';
import {
  type FavouritesPage,
  FavouritesStore,
  notPublic,
} from './favourites.store';

/**
 * The person's hearts (M2): `PUT`/`DELETE /v1/account/favourites/{storyId}` and
 * `GET /v1/account/favourites`, all in the person's own database session, where the
 * `favourite` table shows them their own rows and nobody else's. Hearts are private (founder,
 * 2026-10-25): no counts anywhere here. The list shows approved stories only (the
 * story's current status entry), so a story that is no longer public drops out of it on its own; with `storyId` it answers "which of these are my
 * favourites?" for a page of cards, which web's browser asks.
 */
@Controller('v1/account/favourites')
export class FavouritesController {
  constructor(
    private readonly people: PersonSessions,
    private readonly urls: MediaUrls,
  ) {}

  @Get()
  @RequiresRole('User')
  async list(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query() query: Record<string, unknown>,
    @Headers('if-none-match') ifNoneMatch?: string,
  ): Promise<FavouritesPage | undefined> {
    const parsed = parseFavouritesQuery(query);
    const page = await this.people.run(req, ({ session }) =>
      new FavouritesStore(session, this.urls).read(parsed),
    );
    const etag = weakETag(page);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('ETag', etag);
    if (ifNoneMatches(ifNoneMatch, etag)) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return page;
  }

  @Put(':storyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresRole('User')
  async add(
    @Req() req: Request,
    @Param('storyId') storyId: string,
  ): Promise<void> {
    if (!RECORD_ID.test(storyId)) throw notPublic();
    await retryOnConflict(
      () =>
        this.people.run(req, ({ session }) =>
          new FavouritesStore(session, this.urls).add(storyId),
        ),
      { record: `story:${storyId}` },
    );
  }

  @Delete(':storyId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresRole('User')
  async remove(
    @Req() req: Request,
    @Param('storyId') storyId: string,
  ): Promise<void> {
    if (!RECORD_ID.test(storyId)) return; // can't be a heart: nothing to remove
    await retryOnConflict(
      () =>
        this.people.run(req, ({ session }) =>
          new FavouritesStore(session, this.urls).remove(storyId),
        ),
      { record: `story:${storyId}` },
    );
  }
}

@Module({ controllers: [FavouritesController] })
export class FavouritesModule {}
