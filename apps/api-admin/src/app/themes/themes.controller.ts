import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Module,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { ProblemException } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { changesFor, OTHER, parsePicture } from './theme-picture';
import { currentEvent } from '@heisreal/logging/event';
import { ThemesStore } from './themes.store';

/** The contract's `AdminThemes`. */
export interface AdminThemes {
  version: number;
  categories: {
    id: string;
    name: string;
    themes: {
      id: string;
      name: string;
      highlighted: boolean;
      storyCount: number;
    }[];
  }[];
}

/** `If-Match: "<version>"`; the themes' version starts at 0. */
function parseIfMatch(
  header: string | undefined,
): number | undefined | 'invalid' {
  if (header === undefined || header.trim() === '') return undefined;
  const m = /^"(0|[1-9]\d{0,8})"$/.exec(header.trim());
  return m ? Number(m[1]) : 'invalid';
}

/** 412: never merged; the admin reloads and makes their changes again. */
const stale = () =>
  new ProblemException(
    HttpStatus.PRECONDITION_FAILED,
    'stale_version',
    'Precondition failed',
    'Someone else changed themes. Reload to see their changes',
  );

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/**
 * api-admin.yaml, tag Themes (themes plan v3): the categories and themes for /admin/themes, for
 * Admin and above. The page holds every change and saves the finished picture at the
 * version it loaded; anything missing from the picture is deleted.
 */
@Controller('v1/admin/themes')
export class ThemesController {
  constructor(
    private readonly store: ThemesStore,
    private readonly people: PersonSessions,
  ) {}

  @Get()
  @RequiresRole('Admin')
  async get(@Res({ passthrough: true }) res: Response): Promise<AdminThemes> {
    const { version, categories, themes } = await this.store.current();
    // How many stories (any status) carry each theme, for the Save summary.
    const used = await this.store.storyCounts();
    // Always in full (no 304): the story counts change without the version.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('ETag', `"${version}"`);
    return {
      version,
      categories: [...categories]
        .sort(
          (a, b) =>
            Number(a.id === OTHER) - Number(b.id === OTHER) || byName(a, b),
        )
        .map((c) => ({
          id: c.id,
          name: c.name,
          themes: themes
            .filter((t) => t.category === c.id)
            .sort(byName)
            .map((t) => ({
              id: t.id,
              name: t.name,
              highlighted: t.highlighted,
              storyCount: used.get(t.id) ?? 0,
            })),
        })),
    };
  }

  /**
   * SaveThemes: the whole picture at the version read (If-Match; 412 if anyone saved since,
   * including at the same moment, which conflicts at commit; 428 if missing). Checked once
   * (names tidied, no duplicates ignoring case, Other kept), then the difference is written in
   * one transaction: all or nothing.
   */
  @Put()
  @RequiresRole('Admin')
  async save(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
    @Headers('if-match') ifMatchHeader?: string,
  ) {
    const version = parseIfMatch(ifMatchHeader);
    if (version === undefined) {
      throw new ProblemException(
        HttpStatus.PRECONDITION_REQUIRED,
        'if_match_required',
        'Precondition required',
        'This command needs If-Match with the themes’ version.',
      );
    }
    if (version === 'invalid') throw stale();
    const picture = parsePicture(body);
    const current = await this.store.current();
    if (current.version !== version) throw stale();
    const changes = changesFor(picture, current);
    const { role } = await this.people.authenticate(req);
    // Who saves: the admin's own user record, from their own database session.
    const user = await this.people.run(req, async ({ user }) => user);
    const row = await this.store.save(changes, { version, user, role });
    if (row === 'stale') throw stale();
    currentEvent()?.set({
      action: 'themes.save',
      themes: {
        version: row.version,
        deleted_count: changes.deleteThemes.length,
        added_count: changes.createThemes.length,
        changed_count: changes.updateThemes.length,
      },
    });
    res.setHeader('ETag', `"${row.version}"`);
    return { id: 'current', version: row.version };
  }
}

@Module({ controllers: [ThemesController], providers: [ThemesStore] })
export class ThemesModule {}
