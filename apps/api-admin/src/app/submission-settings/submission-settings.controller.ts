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
import { ifNoneMatches, ProblemException, recordKey } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { currentEvent } from '@heisreal/logging/event';
import { SubmissionSettingsStore } from './submission-settings.store';

const MIB = 1_048_576;

/**
 * What each limit may be set to, inclusive. The maxima are the schema's own (story.body's 50,000
 * characters, story.themeRefs' 20 themes, fn::settings::upload_ceilings' cost ceilings, and the
 * typo guards on the counts), so a value the database would refuse is a field error here instead
 * of a 500. The media minima are one unit of what /admin/limits shows (1 MB, 1 minute): nothing
 * smaller can be typed there, and no real recording is smaller. Besides these, each minimum must
 * be at most its maximum (storyTextMin ≤ storyTextMax, themesMin ≤ themesMax), as the database
 * checks. The theme counts are checked at submission only (themes plan v3), and may be 0.
 */
export const BOUNDS = {
  storyTextMin: { min: 1, max: 50_000 },
  storyTextMax: { min: 1, max: 50_000 },
  themesMin: { min: 0, max: 20 },
  themesMax: { min: 0, max: 20 },
  openDraftsMax: { min: 1, max: 1000 },
  submissionsPer7Days: { min: 1, max: 1000 },
  uploadRequestsPerHour: { min: 1, max: 10_000 },
  uploadsPer7Days: { min: 1, max: 1000 },
  videoMaxBytes: { min: MIB, max: 10_737_418_240 }, // 10 GiB
  audioMaxBytes: { min: MIB, max: 2_147_483_648 }, // 2 GiB
  mediaMaxSeconds: { min: 60, max: 10_800 }, // 3 hours
  // Joel, 2026-11-20: one picture's file, from 200 KiB; at most what the longest picture upload
  // time carries at 200 bytes a second (MA4 D: 35,400 s × 200 = 7,080,000 bytes).
  imageMaxBytes: { min: 204_800, max: 7_080_000 },
  // MA4 D (Joel, 2026-12-29): the longest we allow for sending each kind of file, 10 minutes to
  // 9 h 50 min (fn::upload::longest_upload). A picture's must also carry imageMaxBytes at 200
  // bytes a second (parseSettings, submissionSettings_check).
  imageMaxUploadSeconds: { min: 600, max: 35_400 },
  audioMaxUploadSeconds: { min: 600, max: 35_400 },
  videoMaxUploadSeconds: { min: 600, max: 35_400 },
  // Joel, 2026-11-11: days until the nightly housekeeping deletes a rejected story, and a
  // story left in editing after it was sent (fn::story::deletes_at).
  rejectedRetentionDays: { min: 7, max: 3650 },
  editingRetentionDays: { min: 7, max: 3650 },
} as const;
type Field = keyof typeof BOUNDS;
const FIELDS = Object.keys(BOUNDS) as Field[];
export type SubmissionSettings = Record<Field, number>;

/** A field error, as RFC 9457 `errors[]`. */
const invalid = (pointer: string, code: string, message: string) =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    [{ pointer, code, message }],
  );

/** `UpdateSubmissionSettings`'s body: every limit, each within BOUNDS, minima at most maxima. */
export function parseSettings(body: unknown): SubmissionSettings {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('', 'invalid_body', 'A JSON object.');
  }
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).find((k) => !Object.hasOwn(BOUNDS, k));
  if (unknown) {
    throw invalid(
      `/${unknown}`,
      'unknown_field',
      'Not a field of this command.',
    );
  }
  const out = {} as SubmissionSettings;
  for (const field of FIELDS) {
    const v = b[field];
    const { min, max } = BOUNDS[field];
    if (v === undefined) throw invalid(`/${field}`, 'required', 'Required.');
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      throw invalid(
        `/${field}`,
        'out_of_range',
        `A whole number from ${min} to ${max}.`,
      );
    }
    out[field] = v;
  }
  if (out.storyTextMin > out.storyTextMax) {
    throw invalid(
      '/storyTextMin',
      'min_over_max',
      'The shortest story can’t be longer than the longest.',
    );
  }
  if (out.themesMin > out.themesMax) {
    throw invalid(
      '/themesMin',
      'min_over_max',
      'The fewest themes can’t be more than the most.',
    );
  }
  checkPictureTime(out);
  return out;
}

/** The slowest picture upload the images zone accepts, in bytes a second. */
export const SLOWEST_PICTURE_BYTES_PER_SECOND = 200;

/**
 * The largest picture file must arrive within the longest picture upload at the slowest speed
 * the images zone accepts, whichever of the two the Admin changed: both fields say why (the
 * database checks the same, submissionSettings_check).
 */
function checkPictureTime(s: SubmissionSettings) {
  const needed = Math.ceil(s.imageMaxBytes / SLOWEST_PICTURE_BYTES_PER_SECOND);
  if (s.imageMaxUploadSeconds >= needed) return;
  throw new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    [
      {
        pointer: '/imageMaxUploadSeconds',
        code: 'too_short_for_picture',
        message: `At least ${needed} seconds: the largest picture file takes that long at ${SLOWEST_PICTURE_BYTES_PER_SECOND} bytes a second.`,
      },
      {
        pointer: '/imageMaxBytes',
        code: 'too_big_for_upload_time',
        message: `At most ${s.imageMaxUploadSeconds * SLOWEST_PICTURE_BYTES_PER_SECOND} bytes: the longest picture upload carries that much at ${SLOWEST_PICTURE_BYTES_PER_SECOND} bytes a second.`,
      },
    ],
  );
}

/** `If-Match: "<version>"`: the version, undefined when missing, or 'invalid'. */
export function parseIfMatch(
  header: string | undefined,
): number | undefined | 'invalid' {
  if (header === undefined || header.trim() === '') return undefined;
  const m = /^"([1-9]\d{0,8})"$/.exec(header.trim());
  return m ? Number(m[1]) : 'invalid';
}

/** 412: someone saved the limits since the page read them. */
const stale = () =>
  new ProblemException(
    HttpStatus.PRECONDITION_FAILED,
    'stale_version',
    'Precondition failed',
    'Someone else changed the limits since you read them: reload, then make your changes again.',
  );

const missing = () =>
  new ProblemException(
    HttpStatus.NOT_FOUND,
    'not_found',
    'Not found',
    'The settings record is missing (data script 0001 writes it).',
  );

/**
 * api-admin.yaml, tag SubmissionSettings: the submission limits everyone
 * submits under, in the one record `submissionSettings:current`, for Admin and above. An
 * admin reads them at /admin/limits and saves the whole set at the version they read (If-Match);
 * a new value applies to everyone's next action, with no grandfathering (Joel, 2026-10-30). The
 * row names the admin who saved last and their role (`changedBy`, `changedByRole`).
 */
@Controller('v1/admin/submission-settings')
export class SubmissionSettingsController {
  constructor(
    private readonly store: SubmissionSettingsStore,
    private readonly people: PersonSessions,
  ) {}

  @Get()
  @RequiresRole('Admin')
  async get(
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    const { row, values } = await this.store.read();
    if (!row) throw missing();
    const etag = `"${Number(row['version'])}"`;
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('ETag', etag);
    if (ifNoneMatches(ifNoneMatch, etag)) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return {
      version: Number(row['version']),
      updatedAt: new Date(String(row['updatedAt'])).toISOString(),
      // Their user record's id (Clerk holds names).
      changedBy: row['changedBy'] ? recordKey(String(row['changedBy'])) : null,
      settings: Object.fromEntries(
        FIELDS.map((f) => [f, Number(values[f])]),
      ) as SubmissionSettings,
      bounds: BOUNDS,
    };
  }

  /**
   * UpdateSubmissionSettings: every limit, at the version read (If-Match; 412 if someone saved
   * since, 428 if missing). One transaction checks the version and writes; two admins saving
   * at once conflict at commit, and the loser's retry gets 412 too.
   */
  @Put()
  @RequiresRole('Admin')
  async update(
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
        'This command needs If-Match with the settings’ version.',
      );
    }
    if (version === 'invalid') throw stale();
    const settings = parseSettings(body);
    const { role } = await this.people.authenticate(req);
    // Who changes them: the admin's own user record, from their own database session.
    const user = await this.people.run(req, async ({ user }) => user);
    const row = await this.store.save({ settings, version, user, role });
    if (row === 'missing') throw missing();
    if (row === 'stale') throw stale();
    currentEvent()?.set({
      action: 'settings.save',
      settings: { version: row.version },
    });
    res.setHeader('ETag', `"${row.version}"`);
    return { id: 'current', version: row.version };
  }
}

@Module({
  controllers: [SubmissionSettingsController],
  providers: [SubmissionSettingsStore],
})
export class SubmissionSettingsModule {}
