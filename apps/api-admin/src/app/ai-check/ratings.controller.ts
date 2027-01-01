import {
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { isStoryId } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { conditional, iso, scored } from './answers';
import { RatingsStore } from './ratings.store';

/** api-admin.yaml, tag AiCheck: one rating, for the page that asked for it and waits. */
@Controller('v1/admin/ratings')
export class RatingsController {
  constructor(
    private readonly store: RatingsStore,
    private readonly people: PersonSessions,
  ) {}

  @Get(':id')
  @RequiresRole('Moderator')
  async getRating(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const { role } = await this.people.authenticate(req);
    const row = isStoryId(id)
      ? await this.store.byId(id, role === 'Admin')
      : undefined;
    if (!row) throw new NotFoundException();
    return conditional(
      res,
      {
        id: row.id,
        at: iso(row.at),
        subject: row.subject,
        configId: row.config.id,
        configVersion: row.config.version ?? null,
        main: row.main ?? null,
        error: row.error ?? null,
        areas: scored(row.config.areas, row.areaScores),
      },
      ifNoneMatch,
    );
  }
}
