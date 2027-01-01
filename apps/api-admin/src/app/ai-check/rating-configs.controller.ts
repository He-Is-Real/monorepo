import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { isStoryId, ProblemException } from '@heisreal/http';
import { currentEvent } from '@heisreal/logging/event';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { STAFF_CLERK, type StaffClerk } from '../staff/staff-clerk';
import { conditional, invalid, iso } from './answers';
import { AiChecks } from './ai-checks';
import {
  parseConfig,
  parsePage,
  parseSet,
  parseSubject,
} from './rating-config-input';
import {
  type ConfigRow,
  type ConfigSummaryRow,
  RatingConfigsStore,
  type SaveRefusal,
} from './rating-configs.store';
import { TestStoriesStore } from './test-stories.store';

/** What the refused save is answered with. */
function refused(why: SaveRefusal): ProblemException {
  if (why === 'changed') {
    return new ProblemException(
      HttpStatus.CONFLICT,
      'configuration_changed',
      'Conflict',
      'Another version was saved meanwhile: reload, then make your changes again.',
    );
  }
  if (why === 'unknown_principles') {
    return invalid(
      '/principlesVersion',
      'unknown_version',
      'There’s no such version of the Sharing Principles.',
    );
  }
  return invalid(
    `/areas/${why.unknownKey}/key`,
    'unknown_key',
    'No configuration has an area with this key. Leave it out for a new area.',
  );
}

/**
 * api-admin.yaml, tag AiCheck: what the AI is told. Staff read the saved versions; only an Admin
 * saves one, and only Admins see drafts (AIM-10, AIM-22). Nothing here changes a saved row.
 */
@Controller('v1/admin/rating-configs')
export class RatingConfigsController {
  constructor(
    private readonly store: RatingConfigsStore,
    private readonly tests: TestStoriesStore,
    private readonly checks: AiChecks,
    private readonly people: PersonSessions,
    @Inject(STAFF_CLERK) private readonly clerk: StaffClerk,
  ) {}

  @Get()
  @RequiresRole('Moderator')
  async listRatingConfigs(
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Query('limit') limit?: unknown,
    @Query('cursor') cursor?: unknown,
  ) {
    const { take, before } = parsePage(limit, cursor);
    const rows = await this.store.versions(before, take + 1);
    const page = rows.slice(0, take);
    const [emails, tested] = await Promise.all([
      this.emailsOf(page),
      this.tests.tested(page.map((r) => r.id)),
    ]);
    return conditional(
      res,
      {
        data: page.map((r) => ({
          ...summary(r, emails),
          hasTestRun: tested.has(r.id),
        })),
        nextCursor:
          rows.length > take ? String(page.at(-1)?.version ?? '') : null,
      },
      ifNoneMatch,
    );
  }

  @Get('current')
  @RequiresRole('Moderator')
  async getCurrentRatingConfig(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const live = await this.store.inUse();
    if (!live) {
      throw new ProblemException(
        HttpStatus.NOT_FOUND,
        'no_configuration',
        'Not found',
        'No AI check configuration has been saved yet.',
      );
    }
    const { role } = await this.people.authenticate(req);
    const [lastCheckedStoryId, draft] = await Promise.all([
      this.store.lastCheckedStory(),
      role === 'Admin' ? this.myDraft(req, live.at) : undefined,
    ]);
    const emails = await this.emailsOf(draft ? [live, draft] : [live]);
    return conditional(
      res,
      {
        ...full(live, emails),
        lastCheckedStoryId,
        // A Moderator isn't told that drafts exist.
        ...(role === 'Admin'
          ? { latestDraft: draft ? full(draft, emails) : null }
          : {}),
      },
      ifNoneMatch,
    );
  }

  @Get(':id')
  @RequiresRole('Moderator')
  async getRatingConfig(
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
    return conditional(res, full(row, await this.emailsOf([row])), ifNoneMatch);
  }

  /** Saves the next version, or stores a draft so it can be tested. */
  @Post()
  @RequiresRole('Admin')
  async saveRatingConfig(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ) {
    const { version, input } = parseConfig(body);
    const user = await this.people.run(req, async ({ user }) => user);
    const saved = await this.store.save(input, version, user);
    if (typeof saved === 'string' || 'unknownKey' in saved) {
      throw refused(saved);
    }
    currentEvent()?.set({
      action: version === null ? 'ai_check.draft' : 'ai_check.save',
      rating: { config_id: saved.id, config_version: version ?? undefined },
    });
    res.status(saved.created ? HttpStatus.CREATED : HttpStatus.OK);
    res.setHeader('Location', `/v1/admin/rating-configs/${saved.id}`);
    return { id: saved.id, version };
  }

  /** Asks for one rating with the version in use or a draft ("Check with the draft"). */
  @Post(':id/checks')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequiresRole('Admin')
  async checkWithRatingConfig(@Param('id') id: string, @Body() body: unknown) {
    const subject = parseSubject(body);
    if (!isStoryId(id)) throw new NotFoundException();
    return this.checks.check(id, subject);
  }

  /** Starts a test on the working test stories, or the final check on those held back. */
  @Post(':id/test-run')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequiresRole('Admin')
  async startRatingTestRun(@Param('id') id: string, @Body() body: unknown) {
    const set = parseSet(body);
    if (!isStoryId(id)) throw new NotFoundException();
    return this.checks.test(id, set);
  }

  private async myDraft(req: Request, since: string) {
    const user = await this.people.run(req, async ({ user }) => user);
    return this.store.newestDraft(user, since);
  }

  private emailsOf(rows: ConfigSummaryRow[]): Promise<Map<string, string>> {
    return this.clerk.emails(rows.flatMap((r) => r.savedByClerkId ?? []));
  }
}

const summary = (r: ConfigSummaryRow, emails: Map<string, string>) => ({
  id: r.id,
  version: r.version ?? null,
  at: iso(r.at),
  savedByEmail: emails.get(r.savedByClerkId ?? '') ?? null,
  principlesVersion: r.principlesVersion,
});

const full = (r: ConfigRow, emails: Map<string, string>) => ({
  ...summary(r, emails),
  systemPrompt: r.systemPrompt,
  areas: r.areas.map(({ key, title, guidance }) => ({ key, title, guidance })),
  model: r.model,
});
