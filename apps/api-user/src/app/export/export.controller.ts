import {
  Controller,
  Get,
  HttpStatus,
  Inject,
  Module,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { SURREAL } from '@heisreal/database';
import { ProblemException } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import { MediaUrls } from '@heisreal/story-cards';
import type { Request, Response } from 'express';
import type { Surreal } from 'surrealdb';
import {
  CLERK_BACKEND,
  type ClerkBackend,
  type ClerkProfile,
} from '../erasure/clerk-backend';
import {
  BUNNY_STREAM,
  type BunnyStream,
} from '@heisreal/story-cards/bunny-stream';
import { uploaderOf } from '../stories/upload-limits.store';
import { readHeld } from './export.store';
import { heldVideoIds, LINK_SECONDS, toExport } from './my-data';
import { currentEvent } from '@heisreal/logging/event';

/** The site's public origin for story-page links (web_site_url, as `SITE_URL`). */
export const SITE_URL = Symbol('SITE_URL');

/**
 * `SITE_URL`, an http(s) origin with no path or trailing slash; unset or empty: `null`, and the
 * file carries no story-page links. Anything else fails startup.
 */
export function siteUrlFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const value = env['SITE_URL']?.trim() ?? '';
  if (value === '') return null;
  let origin: string | null = null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:')
      origin = url.origin;
  } catch {
    // reported below
  }
  if (origin !== value) throw new Error('SITE_URL is not an http(s) origin');
  return value;
}

/**
 * "Download my data" (GDPR Art 15 and Art 20; M2 plan PR 12): `GET /v1/account/export`, the
 * profile's Your data. Everything the database holds about the person, read in their own session
 * alone (but for the limits that apply to them, export.store.ts), so it can't include anyone else's
 * rows; then what Clerk holds, read with
 * Clerk's secret key and never stored. Media never pass through here: each item is its Bunny id
 * and, with its story, a link signed for 7 days (the media link signer, `MediaUrls`; Joel
 * 2026-11-06, B) to download Bunny's MP4 copy of it where Bunny made one (Bunny's API says which,
 * one call per video, as the database doesn't know). The browser fetches nothing through us. All or
 * nothing: if Clerk or Bunny can't answer, the person gets `503` and tries again, never a file
 * that silently misses their sign-in details or a download link.
 */
@Controller('v1/account/export')
export class ExportController {
  constructor(
    private readonly people: PersonSessions,
    private readonly urls: MediaUrls,
    @Inject(CLERK_BACKEND) private readonly clerk: ClerkBackend,
    @Inject(BUNNY_STREAM) private readonly bunny: BunnyStream | null,
    @Inject(SITE_URL) private readonly siteUrl: string | null,
    @Inject(SURREAL) private readonly service: Surreal,
  ) {}

  @Get()
  @RequiresRole('User')
  async exportMyData(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { role, clerkUserId } = await this.people.authenticate(req);
    const generatedAt = new Date();
    // The database first: only a live person's session opens (401 otherwise), so Clerk is
    // never asked about an account that's gone.
    // Everything the person has, in one session: a fresh pass.
    const held = await this.people.run(
      req,
      ({ session, user }) =>
        readHeld(session, this.service, uploaderOf(user, role)),
      'slow',
    );
    const signIn = await this.signInDetails(clerkUserId);
    const mp4Heights = await this.mp4Copies(heldVideoIds(held));
    const file = toExport(held, {
      role: role as string,
      signIn,
      urls: this.urls.expiringIn(LINK_SECONDS),
      siteUrl: this.siteUrl,
      mp4Heights,
      generatedAt,
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="he-is-real-my-data-${generatedAt.toISOString().slice(0, 10)}.json"`,
    );
    return file;
  }

  /**
   * The largest MP4 copy Bunny made of each of these videos. A person with no videos needs no
   * answer from Bunny. Without Bunny's key (uploads switched off) existing videos still have
   * copies we can't look up, so that is "unavailable" too, never "no MP4": all or nothing.
   */
  private async mp4Copies(videoIds: string[]): Promise<Map<string, number>> {
    if (videoIds.length === 0) return new Map();
    const bunny = this.bunny;
    try {
      if (!bunny) throw new Error('no Bunny Stream key configured');
      const videos = await Promise.all(videoIds.map((id) => bunny.video(id)));
      return new Map(
        videoIds.flatMap((id, i) => {
          const height = videos[i]?.mp4Height;
          return height ? [[id, height] as const] : [];
        }),
      );
    } catch (err) {
      // The message names a status at most, never the person or the video.
      currentEvent()?.set({
        error: {
          type: 'BunnyReadFailed',
          message: err instanceof Error ? err.message : 'error',
        },
      });
      throw new ProblemException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'export_unavailable',
        'Service unavailable',
        'We couldn’t read your videos’ details just now. Please try again in a moment.',
      );
    }
  }

  private async signInDetails(clerkUserId: string): Promise<ClerkProfile> {
    try {
      return await this.clerk.getUser(clerkUserId);
    } catch (err) {
      // The message names a status at most, never the person.
      currentEvent()?.set({
        error: {
          type: 'ClerkReadFailed',
          message: err instanceof Error ? err.message : 'error',
        },
      });
      throw new ProblemException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'export_unavailable',
        'Service unavailable',
        'We couldn’t read your sign-in details just now. Please try again in a moment.',
      );
    }
  }
}

@Module({
  controllers: [ExportController],
  providers: [{ provide: SITE_URL, useFactory: () => siteUrlFromEnv() }],
})
export class ExportModule {}
