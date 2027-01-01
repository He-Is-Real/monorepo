import {
  Controller,
  Get,
  Headers,
  NotFoundException,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { isStoryId } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { conditional, iso, scored } from './answers';
import { TestStoriesStore } from './test-stories.store';

/** api-admin.yaml, tag AiCheck: how a configuration did on the test stories (AITS-13). */
@Controller('v1/admin/rating-test-stories')
export class TestStoriesController {
  constructor(
    private readonly store: TestStoriesStore,
    private readonly people: PersonSessions,
  ) {}

  @Get()
  @RequiresRole('Moderator')
  async listRatingTestStories(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Query('config') config?: unknown,
  ) {
    const { role } = await this.people.authenticate(req);
    const found =
      typeof config === 'string' && isStoryId(config)
        ? await this.store.results(config, role === 'Admin')
        : undefined;
    if (!found) throw new NotFoundException();
    const { areas, run, data, summary, finalCheck } = found;
    return conditional(
      res,
      {
        run,
        data: data.map(({ rating, ...story }) => ({
          ...story,
          rating: rating
            ? {
                id: rating.id,
                at: iso(rating.at),
                main: rating.main ?? null,
                error: rating.error ?? null,
                areas: scored(areas, rating.areaScores),
              }
            : null,
        })),
        summary,
        finalCheck,
      },
      ifNoneMatch,
    );
  }
}
