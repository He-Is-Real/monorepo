import {
  BadRequestException,
  Controller,
  Get,
  Module,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { isStoryId, recordKey } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import type { Response } from 'express';
import { isCursorTime } from '../cursor-time';
import { AllStoriesStore, type SummaryRow } from './all-stories.store';

type Opt<T> = T | null | undefined;

const or = <T>(v: Opt<T>): T | null => v ?? null;
const iso = (d: Opt<string>) => (d ? new Date(d).toISOString() : null);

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

function encodeCursor(row: { createdAt: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.createdAt, row.id])).toString(
    'base64url',
  );
}

function decodeCursor(raw: string | undefined): [string, string] | undefined {
  if (raw === undefined) return undefined;
  try {
    const [createdAt, id] = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as unknown[];
    if (
      typeof createdAt === 'string' &&
      isCursorTime(createdAt) &&
      typeof id === 'string' &&
      isStoryId(id)
    ) {
      return [createdAt, id];
    }
  } catch {
    // fall through
  }
  throw invalid('/cursor', 'The cursor isn’t one this service gave out');
}

function toSummary(r: SummaryRow) {
  return {
    id: recordKey(r.id),
    slug: r.slug,
    title: r.title,
    status: r.status,
    primaryFormat: r.primaryFormat,
    submitter: recordKey(r.submitter),
    createdAt: iso(r.createdAt) as string,
    updatedAt: iso(r.updatedAt) as string,
    version: r.version,
  };
}

/**
 * api-admin.yaml, tag AllStories (Joel 2026-11-05): admins see every story in every
 * status, drafts included, with its status log and files, read-only. api-admin's login
 * reads every story (schema-04-stories.surql, story's permissions); the Admin role is checked here, as every
 * api-admin route's role is. Moderators and admins see stories from `pending` on, through
 * moderation, never here. No route here writes.
 */
@Controller('v1/admin/stories')
export class AllStoriesController {
  constructor(private readonly store: AllStoriesStore) {}

  @Get()
  @RequiresRole('Admin')
  async listAllStories(
    @Res({ passthrough: true }) res: Response,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    const take = parseLimit(limit);
    const rows = await this.store.list(decodeCursor(cursor), take + 1);
    const page = rows.slice(0, take);
    const last = page.at(-1);
    res.setHeader('Cache-Control', 'private, no-store');
    return {
      data: page.map(toSummary),
      nextCursor:
        rows.length > take && last
          ? encodeCursor({ createdAt: last.createdAt, id: recordKey(last.id) })
          : null,
    };
  }

  @Get(':id')
  @RequiresRole('Admin')
  async getAnyStory(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!isStoryId(id)) throw new NotFoundException();
    const found = await this.store.get(id);
    if (!found) throw new NotFoundException();
    const { story: s, log } = found;
    res.setHeader('Cache-Control', 'private, no-store');
    return {
      ...toSummary(s),
      description: s.description,
      body: or(s.body),
      bylineName: or(s.bylineName),
      themes: s.themes.flatMap((t) =>
        t.name ? [{ id: t.id, name: t.name }] : [],
      ),
      media: (s.media ?? []).map((m) => ({
        format: m.format,
        bunnyVideoId: or(m.bunnyVideoId),
        thumbnailPath: or(m.thumbnailPath),
        width: or(m.width),
        height: or(m.height),
        durationSeconds: or(m.durationSeconds),
        processing: or(m.processing),
      })),
      image: s.image
        ? {
            path: s.image.path,
            width: s.image.width,
            height: s.image.height,
            processing: or(s.image.processing),
          }
        : null,
      socialMediaSharingConsent:
        s.sharingVersion != null && s.sharingAt
          ? {
              version: s.sharingVersion,
              agreedAt: iso(s.sharingAt) as string,
            }
          : null,
      statusLog: log.map((e) => ({
        id: recordKey(e.id),
        status: e.status,
        actor: e.actor,
        by: or(e.by),
        comment: or(e.comment),
        storyVersion: e.storyVersion,
        at: iso(e.at) as string,
        publishedAt: iso(e.publishedAt),
        hiddenReason: or(e.hiddenReason),
      })),
    };
  }
}

@Module({ controllers: [AllStoriesController], providers: [AllStoriesStore] })
export class AllStoriesModule {}
