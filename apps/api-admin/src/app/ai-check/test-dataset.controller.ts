import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { ifNoneMatches, isStoryId, ProblemException } from '@heisreal/http';
import { currentEvent } from '@heisreal/logging/event';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { STAFF_CLERK, type StaffClerk } from '../staff/staff-clerk';
import { parseIfMatch } from '../submission-settings/submission-settings.controller';
import { conditional, invalid, iso } from './answers';
import { parseTestStoryPatch } from './test-dataset-input';
import {
  type DatasetRow,
  type SaveTestStoryRefusal,
  TestDatasetStore,
} from './test-dataset.store';

/** A save's only content type: the body parsers read plain JSON and forms too. */
const MERGE_PATCH = 'application/merge-patch+json';

const stale = () =>
  new ProblemException(
    HttpStatus.PRECONDITION_FAILED,
    'stale_version',
    'Precondition failed',
    'Someone else changed this test story. Reload to see their changes',
  );

const heldBack = () =>
  new ProblemException(
    HttpStatus.FORBIDDEN,
    'test_story_held_back',
    'Forbidden',
    'The ratings of a validation set story are never shown.',
  );

/** What the refused save is answered with. */
function refused(why: SaveTestStoryRefusal) {
  if (why === 'not_found') return new NotFoundException();
  if (why === 'stale') return stale();
  return invalid(
    '/expected',
    'min_over_max',
    'The lowest can’t be above the highest.',
  );
}

/**
 * api-admin.yaml, tag AiCheck: the AI Test Dataset, where staff change what the AI check is
 * expected to give each test story (AITD-4) and see what it gave one (AITD-7). No body sent here is ever logged (configure.ts).
 */
@Controller('v1/admin/rating-test-stories')
export class TestDatasetController {
  constructor(
    private readonly store: TestDatasetStore,
    private readonly people: PersonSessions,
    @Inject(STAFF_CLERK) private readonly clerk: StaffClerk,
  ) {}

  @Get()
  @RequiresRole('Moderator')
  async listRatingTestStories(
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const rows = await this.store.all();
    const emails = await this.emailsOf(rows);
    return conditional(
      res,
      { data: rows.map((r) => listed(r, emails)) },
      ifNoneMatch,
    );
  }

  @Get(':id')
  @RequiresRole('Moderator')
  async getRatingTestStory(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const row = isStoryId(id) ? await this.store.byId(id) : undefined;
    if (!row) throw new NotFoundException();
    const etag = `"${row.version}"`;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('ETag', etag);
    if (ifNoneMatches(ifNoneMatch, etag)) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return {
      ...listed(row, await this.emailsOf([row])),
      body: row.body ?? null,
      transcript: row.transcript ?? null,
    };
  }

  @Get(':id/ratings')
  @RequiresRole('Moderator')
  async listRatingTestStoryRatings(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const rows = isStoryId(id) ? await this.store.ratings(id) : undefined;
    if (!rows) throw new NotFoundException();
    if (rows === 'heldBack') throw heldBack();
    return conditional(
      res,
      {
        data: rows.map((r) => ({
          id: r.id,
          at: iso(r.at),
          configVersion: r.configVersion,
          main: r.main ?? null,
          error: r.error ?? null,
        })),
      },
      ifNoneMatch,
    );
  }

  @Patch(':id')
  @RequiresRole('Moderator')
  async saveRatingTestStory(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    if (!isStoryId(id)) throw new NotFoundException();
    if (!req.is(MERGE_PATCH)) {
      throw invalid('', 'content_type', `Send the change as ${MERGE_PATCH}.`);
    }
    const version = parseIfMatch(ifMatch);
    if (version === undefined) {
      throw new ProblemException(
        HttpStatus.PRECONDITION_REQUIRED,
        'if_match_required',
        'Precondition required',
        'This command needs If-Match with the test story’s version.',
      );
    }
    if (version === 'invalid') throw stale();
    const patch = parseTestStoryPatch(body);
    const user = await this.people.run(req, async ({ user }) => user);
    const saved = await this.store.save(id, version, patch, user);
    if (typeof saved === 'string') throw refused(saved);
    currentEvent()?.set({ action: 'ai_check.save_test_story' });
    res.setHeader('ETag', `"${saved.version}"`);
    return { id, version: saved.version };
  }

  private emailsOf(rows: DatasetRow[]): Promise<Map<string, string>> {
    return this.clerk.emails(rows.flatMap((r) => r.changedByClerkId ?? []));
  }
}

const listed = (r: DatasetRow, emails: Map<string, string>) => ({
  id: r.id,
  title: r.title,
  primaryFormat: r.primaryFormat,
  expected: r.expected,
  expectedNote: r.expectedNote,
  heldBack: r.heldBack,
  version: r.version,
  changedByEmail: emails.get(r.changedByClerkId ?? '') ?? null,
  changedAt: r.changedAt ? iso(r.changedAt) : null,
});
