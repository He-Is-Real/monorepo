import {
  BadRequestException,
  ForbiddenException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import {
  ifNoneMatches,
  isStoryId,
  ProblemException,
  recordKey,
  weakETag,
} from '@heisreal/http';
import { currentEvent } from '@heisreal/logging/event';
import { RequiresRole } from '@heisreal/roles';
import { MediaUrls } from '@heisreal/story-cards';
import { checkStoryFilters, STORY_FORMATS } from '@heisreal/story-filters';
import type { Request, Response } from 'express';
import { isCursorTime } from '../cursor-time';
import { sharingConsentOf } from '../stories/sharing-consent';
import {
  type Decision,
  type Reviewed,
  parseAnyway,
  parseNote,
  parseReviewTag,
  requireAdminForAnyway,
  reviewTag,
  storyChanged,
  waitOf,
} from './decisions';
import {
  LIST_STATES,
  type ListRow,
  type ListState,
  ModerationStore,
  type Opt,
  type Sort,
  SORTS,
  type StoryRow,
} from './moderation.store';
import { StoryMedia, StoryMediaModule } from './story-media';

/** Moderators' links last one hour (M3 plan concern C6), counted from each answer. */
export const MODERATION_LINK_SECONDS = 60 * 60;

/** A title search is 1–100 characters once trimmed. */
const MAX_SEARCH = 100;

const or = <T>(v: Opt<T>): T | null => v ?? null;
const iso = (d: string) => new Date(d).toISOString();
const isoOr = (d: Opt<string>) => (d ? iso(d) : null);

const invalid = (pointer: string, message: string) =>
  new BadRequestException({
    code: 'validation_failed',
    message,
    errors: [{ pointer, message }],
  });

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return 20;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 50) {
    throw invalid('/limit', 'limit is 1–50');
  }
  return n;
}

/**
 * The cursor: the sort it pages, and the last row's sort time as the database gave it
 * (to the nanosecond) and its own id, so no row repeats or is skipped.
 */
function encodeCursor(sort: Sort, row: ListRow): string {
  const at = sort === 'changed' ? row.updatedAt : row.since;
  return Buffer.from(JSON.stringify([sort, at, recordKey(row.key)])).toString(
    'base64url',
  );
}

/** A cursor this service gave out for this sort, as [time, id]; anything else is a `400`. */
function decodeCursor(
  raw: string | undefined,
  sort: Sort,
): [string, string] | undefined {
  if (raw === undefined) return undefined;
  try {
    const [given, at, entry] = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as unknown[];
    if (
      given === sort &&
      typeof at === 'string' &&
      isCursorTime(at) &&
      typeof entry === 'string' &&
      isStoryId(entry)
    ) {
      return [at, entry];
    }
  } catch {
    // fall through
  }
  throw invalid('/cursor', 'The cursor isn’t one this service gave out');
}

/** A query parameter's values: none, one, or repeated (Express's simple parser). */
function many(raw: unknown, pointer: string): string[] {
  if (raw === undefined) return [];
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw) && raw.every((v) => typeof v === 'string'))
    return raw as string[];
  throw invalid(pointer, 'Give it as one value, or repeat the parameter');
}

/**
 * The search, browse's theme and format filter (libs/story-filters) and the sort,
 * checked: anything else is a `400`.
 */
function parseFilters(query: {
  q?: unknown;
  format?: unknown;
  theme?: unknown;
  sort?: unknown;
}) {
  const once = (raw: unknown, pointer: string) => {
    const values = many(raw, pointer);
    if (values.length > 1) throw invalid(pointer, 'Give this parameter once');
    return values[0];
  };
  const { filters, errors } = checkStoryFilters({
    // Themes stack: `theme` repeats, one value per theme.
    themes: many(query.theme, '/theme'),
    format: once(query.format, '/format'),
  });
  if (errors[0]) throw invalid(errors[0].pointer, errors[0].message);
  const sorts = many(query.sort, '/sort');
  const sort = (sorts[0] ?? 'oldest') as Sort;
  if (sorts.length > 1 || !SORTS.includes(sort)) {
    throw invalid('/sort', `sort is one of ${SORTS.join(', ')}`);
  }
  const qs = many(query.q, '/q');
  const q = qs[0]?.trim();
  if (
    qs.length > 1 ||
    (q !== undefined && (q === '' || [...q].length > MAX_SEARCH))
  ) {
    throw invalid('/q', `A title search is 1–${MAX_SEARCH} characters`);
  }
  return { ...filters, sort, q };
}

/** Drafts never sent are for Admins only. */
function requireAdmin(role?: string): void {
  if (role !== 'Admin') {
    throw new ForbiddenException({
      code: 'role_required',
      message: 'Only an Admin can see drafts never sent',
      requiredRole: 'Admin',
    });
  }
}

/** What a command names in `If-Match` (`reviewTag`): `428` missing, `412` not ours. */
function reviewedOf(ifMatch: string | undefined): Reviewed {
  const reviewed = parseReviewTag(ifMatch);
  if (reviewed === undefined) {
    throw new ProblemException(
      HttpStatus.PRECONDITION_REQUIRED,
      'if_match_required',
      'Precondition required',
      'This command needs If-Match with the story’s reviewTag.',
    );
  }
  if (reviewed === 'invalid') {
    throw storyChanged();
  }
  return reviewed;
}

/** `ETag` and `Cache-Control` for a query; `undefined` (and `304`) if the client has it. */
function conditional<T>(
  res: Response,
  body: T,
  ifNoneMatch: string | undefined,
): T | undefined {
  const etag = weakETag(body);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('ETag', etag);
  if (ifNoneMatches(ifNoneMatch, etag)) {
    res.status(HttpStatus.NOT_MODIFIED);
    return undefined;
  }
  return body;
}

/**
 * api-admin.yaml, tag Moderation (M3 plan PRs 1 and 6): the moderators' list, one
 * story, and the decisions on it: approve, send back, reject (from pending, or hidden by the site:
 * never deleted automatically), hide (from approved) and show again (from hidden); an Admin also deletes it. Moderator and above on all: the database knows moderators only as api-admin's
 * login (M3 plan concern C2), so this role check is the one gate, and the integration tests refuse
 * a User on each route. "Approve anyway" and drafts never sent are Admin only.
 */
@Controller('v1/moderation')
export class ModerationController {
  constructor(
    private readonly store: ModerationStore,
    @Inject(MediaUrls) private readonly links: MediaUrls,
    private readonly people: PersonSessions,
    private readonly media: StoryMedia,
  ) {}

  /**
   * One decision (moderation.store.ts, decide): checked against what the moderator reviewed (`If-Match`),
   * written as the moderator (their own user record, `by`), answering the story's version and, in
   * `ETag`, what the next decision names.
   */
  private async decision(
    req: Request,
    res: Response,
    id: string,
    ifMatch: string | undefined,
    action: Decision,
    { comment, anyway = false }: { comment?: string; anyway?: boolean } = {},
  ) {
    if (!isStoryId(id)) throw new NotFoundException();
    currentEvent()?.set({ story: { id } });
    const reviewed = reviewedOf(ifMatch);
    const { role, email: staffEmail } = await this.people.authenticate(req);
    requireAdminForAnyway(anyway, role);
    // Who decides: the moderator's own user record, from their own database session, and
    // their email from their verified sign-in (the history shows staff who did what).
    const by = await this.people.run(req, async ({ user }) => user);
    // Approve, Approve anyway and Show again put the story on the site.
    const publishes = action === 'approved' || action === 'shownByModerator';
    const checked = publishes ? await this.checkFiles(id, reviewed) : undefined;
    const done = await this.store.decide({
      id,
      reviewed,
      action,
      by,
      staffEmail,
      comment,
      anyway,
      checked,
    });
    // LGG-3: the decision's own read answers the title; plain on the event, never hashed.
    currentEvent()?.set({ story: { title: done.title } });
    // TC14 A: its captions at Bunny follow the decision, once it is saved (never failing it).
    // The saved decision checked that the story's video is the reviewed one.
    await this.media.syncCaptions(id, publishes ? null : reviewed.media);
    res.setHeader('ETag', `"${done.tag}"`);
    return { id, version: done.version };
  }

  /**
   * Approve and Show again, anyway or not, put on the site only the files the moderator's page
   * showed (StoryMedia.refusal), asked as the last thing before the decision is written. The
   * decision is refused for what this finds, or because an upload link had not ended by `at`.
   */
  private async checkFiles(id: string, reviewed: Reviewed) {
    const files = await this.store.files(id);
    return {
      at: files?.at,
      refusal: files && (await this.media.refusal(files, reviewed)),
    };
  }

  @Post('stories/:id/approve')
  @HttpCode(200)
  @RequiresRole('Moderator')
  approveStory(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    const anyway = parseAnyway(body);
    return this.decision(req, res, id, ifMatch, 'approved', { anyway });
  }

  @Post('stories/:id/request-changes')
  @HttpCode(200)
  @RequiresRole('Moderator')
  requestStoryChanges(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    const comment = parseNote(body, 'feedbackToSubmitter');
    return this.decision(req, res, id, ifMatch, 'changesRequested', {
      comment,
    });
  }

  @Post('stories/:id/reject')
  @HttpCode(200)
  @RequiresRole('Moderator')
  rejectStory(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    const comment = parseNote(body, 'feedbackToSubmitter');
    return this.decision(req, res, id, ifMatch, 'rejected', { comment });
  }

  @Post('stories/:id/hide')
  @HttpCode(200)
  @RequiresRole('Moderator')
  hideStory(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    const comment = parseNote(body, 'reason');
    return this.decision(req, res, id, ifMatch, 'hiddenByModerator', {
      comment,
    });
  }

  @Post('stories/:id/show')
  @HttpCode(200)
  @RequiresRole('Moderator')
  showStory(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatch?: string,
  ) {
    const anyway = parseAnyway(body);
    return this.decision(req, res, id, ifMatch, 'shownByModerator', {
      anyway,
    });
  }

  /**
   * Joel, 2026-11-20: put a rejected story back in the waiting list, unchanged and with
   * no note: a `returnedToQueue` entry (→ `pending`).
   */
  @Post('stories/:id/return-to-queue')
  @HttpCode(200)
  @RequiresRole('Moderator')
  returnStoryToQueue(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.decision(req, res, id, ifMatch, 'returnedToQueue');
  }

  /**
   * An Admin's Delete (Joel 2026-11-14): the story in any state an Admin can open, gone as
   * its owner's Delete takes it (moderation.store.ts, deleteStory), whatever changed since the page was
   * opened (no If-Match). Then its videos and picture folder go at Bunny at once (Joel 2026-11-14,
   * StoryMedia). Moderators are refused (403). No Admin's account id is sent or stored:
   * the status log goes with the story, so the database keeps no record of who deleted it.
   */
  @Delete('stories/:id')
  @HttpCode(204)
  @RequiresRole('Admin')
  async deleteModerationStory(@Param('id') id: string): Promise<void> {
    if (!isStoryId(id)) throw new NotFoundException();
    currentEvent()?.set({ story: { id } });
    const { videos, title } = await this.store.deleteStory(id);
    currentEvent()?.set({ story: { title } });
    await this.media.discardDeleted(id, videos);
  }

  @Get('stories')
  @RequiresRole('Moderator')
  async listModerationStories(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Query('state') stateRaw?: unknown,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    const state = (stateRaw ?? 'pending') as ListState;
    if (!LIST_STATES.includes(state)) {
      throw invalid('/state', `state is one of ${LIST_STATES.join(', ')}`);
    }
    const { themes, format, sort, q } = parseFilters(req.query);
    const take = parseLimit(limit);
    const after = decodeCursor(cursor, sort);
    // Drafts never sent, and how many there are, are for Admins only.
    const { role } = await this.people.authenticate(req);
    if (state === 'draft') requireAdmin(role);
    const drafts = role === 'Admin';
    const {
      rows,
      states,
      formats: inFormats,
    } = await this.store.list({
      state,
      sort,
      themes,
      format: format ?? undefined,
      q,
      after,
      take: take + 1,
      drafts,
    });
    const page = rows.slice(0, take);
    const last = page.at(-1);
    const { draft, ...logged } = states;
    // A Moderator never sees how many drafts there are, in `all` neither.
    const seen = drafts ? { ...logged, draft: draft ?? 0 } : logged;
    const all = Object.values(seen).reduce<number>((n, s) => n + (s ?? 0), 0);
    return conditional(
      res,
      {
        data: page.map((r) => ({
          id: recordKey(r.id),
          state: r.standing.state,
          action: or(r.action),
          title: r.title,
          primaryFormat: r.primaryFormat,
          themes: r.themes.flatMap((t) =>
            t.name ? [{ id: t.id, name: t.name }] : [],
          ),
          since: iso(r.since),
          sentAt: isoOr(r.sentAt),
          updatedAt: iso(r.updatedAt),
          // Part 1a: "a problem on our side"; TC22 B: the transcript couldn't be made.
          mediaProblem:
            r.standing.mediaProblem === 'ours' ||
            r.standing.mediaProblem === 'transcript_unavailable'
              ? r.standing.mediaProblem
              : null,
          approvalWait: r.standing.wait ? waitOf(r.standing.wait) : null,
        })),
        nextCursor:
          rows.length > take && last ? encodeCursor(sort, last) : null,
        counts: {
          states: { ...seen, all },
          formats: Object.fromEntries(
            STORY_FORMATS.map((f) => [
              f,
              inFormats.find((x) => x.format === f)?.n ?? 0,
            ]),
          ),
        },
      },
      ifNoneMatch,
    );
  }

  @Get('stories/:id')
  @RequiresRole('Moderator')
  async getModerationStory(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    if (!isStoryId(id)) throw new NotFoundException();
    const found = await this.store.story(id);
    if (!found) throw new NotFoundException();
    const { story: s, log, wait } = found;
    currentEvent()?.set({ story: { id, title: s.title } });
    const { role } = await this.people.authenticate(req);
    // A draft never sent (no status entry) opens for Admins only; to a Moderator it isn't
    // there, as it isn't on their list.
    if (!s.entry && role !== 'Admin') throw new NotFoundException();
    const sent = log.filter((e) => e.action === 'sent').at(-1);
    // Block list: the address and the email it was sent with, for an
    // Admin to block from the page; Moderators never see them. The address is kept 30 days (then
    // housekeeping clears it), the email as long as the story.
    const admin = role === 'Admin';
    const senderIp = admin && sent ? or(sent.senderIp) : null;
    const senderEmail = admin && sent ? or(sent.senderEmail) : null;
    const [blocked, tag] = await Promise.all([
      this.store.senderBlocked(senderEmail, senderIp),
      this.tagOf(s),
    ]);
    return conditional(
      res,
      {
        ...this.storyView(s),
        submittedAt: sent ? iso(sent.at) : null,
        approvalWait: wait ? waitOf(wait) : null,
        senderIp,
        senderIpBlocked: senderIp ? blocked.ip : null,
        senderEmail,
        senderEmailBlocked: senderEmail ? blocked.email : null,
        // Moderators don't need it to review a story.
        socialMediaSharingConsent: admin ? sharingConsentOf(s) : null,
        reviewTag: tag,
        statusLog: log.map((e) => ({
          action: e.action,
          status: e.status,
          actor: e.actor,
          comment: or(e.comment),
          unusableReason: or(e.unusableReason),
          staffEmail: e.actor === 'moderator' ? or(e.staffEmail) : null,
          at: iso(e.at),
        })),
      },
      ifNoneMatch,
    );
  }

  /** What a decision on the story as this page shows it names, with its files' fingerprints. */
  private async tagOf(s: StoryRow): Promise<string> {
    const media = or(s.mediaKey);
    const image = or(s.imageKey);
    // A video or audio file not ready has no player on the page, so nothing was reviewed.
    const played = s.media[0]?.processing === 'ready' ? media : null;
    return reviewTag({
      entry: s.entry ?? '',
      media,
      image,
      ...(await this.media.fingerprints(played, image)),
    });
  }

  /** What the public would see of the story, its files signed for {@link MODERATION_LINK_SECONDS}. */
  private storyView(s: StoryRow) {
    const urls = this.links.expiringIn(MODERATION_LINK_SECONDS);
    return {
      id: recordKey(s.id),
      version: s.version,
      status: s.status,
      title: s.title,
      body: or(s.body),
      bylineName: or(s.bylineName),
      primaryFormat: s.primaryFormat,
      media: s.media.map((m) => {
        // Signed only once Bunny has processed it: before that there is nothing to play.
        const ready = m.processing === 'ready';
        return {
          format: m.format,
          playbackUrl: ready ? urls.playbackUrl(m.videoId) : null,
          thumbnailUrl: ready
            ? urls.thumbnailUrl(m.videoId, m.thumbnailPath)
            : null,
          width: or(m.width),
          height: or(m.height),
          captionsUrl: null,
          durationSeconds: or(m.durationSeconds),
          processing: or(m.processing),
        };
      }),
      image: s.image
        ? {
            url:
              this.media.pictureLink(s.image.path, MODERATION_LINK_SECONDS) ??
              urls.imageUrl(s.image.path),
            width: s.image.width,
            height: s.image.height,
            processing: or(s.image.processing),
          }
        : null,
      // Like the player's link, only once the file can be played (REQ-TRN-024).
      transcript: s.media[0]?.processing === 'ready' ? or(s.transcript) : null,
      themes: s.themes.flatMap((t) =>
        t.name ? [{ id: t.id, name: t.name }] : [],
      ),
    };
  }
}

@Module({
  imports: [StoryMediaModule],
  controllers: [ModerationController],
  providers: [ModerationStore],
})
export class ModerationModule {}
