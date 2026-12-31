import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Module,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { PersonSessions } from '@heisreal/auth';
import { ifNoneMatches, ProblemException, weakETag } from '@heisreal/http';
import { RequiresRole } from '@heisreal/roles';
import type { Request, Response } from 'express';
import { currentEvent } from '@heisreal/logging/event';
import {
  DOCUMENTS,
  type DocumentName,
  LegalDocumentsStore,
} from './legal-documents.store';
const isDocument = (d: string): d is DocumentName =>
  Object.hasOwn(DOCUMENTS, d);

/** The text's limit, as the contract's and the schema's (characters). */
export const MAX_CONTENT = 100_000;

/** A field error, as RFC 9457 `errors[]`. */
const invalid = (pointer: string, code: string, message: string) =>
  new ProblemException(
    HttpStatus.BAD_REQUEST,
    'validation_failed',
    'Validation failed',
    undefined,
    [{ pointer, code, message }],
  );

const notFound = () =>
  new ProblemException(
    HttpStatus.NOT_FOUND,
    'not_found',
    'Not found',
    'There’s no such legal text.',
  );

/**
 * 409: another version of the text was saved meanwhile. Either way: reload, then make the
 * changes again.
 */
const documentChanged = () =>
  new ProblemException(
    HttpStatus.CONFLICT,
    'document_changed',
    'Conflict',
    'Another version of this text was saved meanwhile: reload, then make your changes again.',
  );

/** `PublishLegalDocument`'s body. */
export interface PublishInput {
  /** The number it is saved as: one after the latest the admin edited. */
  version: number;
  /** The new version's Markdown, with `\n` line ends. */
  content: string;
}

function parsePublish(body: unknown): PublishInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('', 'invalid_body', 'A JSON object.');
  }
  const b = body as Record<string, unknown>;
  const unknown = Object.keys(b).find(
    (k) => k !== 'version' && k !== 'content',
  );
  if (unknown) {
    throw invalid(
      `/${unknown}`,
      'unknown_field',
      'Not a field of this command.',
    );
  }
  const version = b['version'];
  if (!(
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 0
  )) {
    throw invalid(
      '/version',
      'invalid_version',
      'The number this version is saved as: one after the latest.',
    );
  }
  if (typeof b['content'] !== 'string') {
    throw invalid('/content', 'required', 'Required.');
  }
  // One line ending, whatever the admin's browser or system sends (the contract's rule).
  const content = b['content'].replace(/\r\n?/g, '\n');
  if (content.trim() === '' || content.length > MAX_CONTENT) {
    throw invalid(
      '/content',
      'invalid_content',
      `The text is required, at most ${MAX_CONTENT} characters.`,
    );
  }
  return { version, content };
}

const iso = (d: string) => new Date(d).toISOString();

/**
 * api-admin.yaml, tag LegalDocuments (plan 4e): the four legal texts, the sharing principles and
 * the Get ready texts, each a series of immutable versions numbered from 0, for Admins at
 * /admin/consent and /admin/get-ready. An admin edits the
 * latest version's Markdown and saves the result as the next number, in force at once. Nothing
 * here changes or deletes a version: the database refuses that anyway, whoever asks.
 */
@Controller('v1/admin/legal-documents')
export class LegalDocumentsController {
  constructor(
    private readonly store: LegalDocumentsStore,
    private readonly people: PersonSessions,
  ) {}

  @Get(':document/versions')
  @RequiresRole('Admin')
  async listVersions(
    @Param('document') document: string,
    @Res({ passthrough: true }) res: Response,
    @Headers('if-none-match') ifNoneMatch?: string,
  ) {
    if (!isDocument(document)) throw notFound();
    const { versions, latest } = await this.store.versions(document);
    // Every environment has version 0 of each text (data/0002, 0004); without one there's nothing to edit.
    if (!latest) throw notFound();
    const body = {
      document,
      latest: {
        version: latest.version,
        releaseDate: iso(latest.release_date),
        content: latest.content,
      },
      data: versions.map((v) => ({
        version: v.version,
        releaseDate: iso(v.release_date),
      })),
    };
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
   * PublishLegalVersion: saves `content` as version `version`, which must be one after the
   * latest (409 `document_changed` otherwise: another admin saved meanwhile). The version names
   * the admin who published it (`publishedBy`, from their own user record, never the
   * request); the database sets its release date. It is in force the moment it commits.
   */
  @Post(':document/versions')
  @RequiresRole('Admin')
  async publish(
    @Param('document') document: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ) {
    if (!isDocument(document)) throw notFound();
    const input = parsePublish(body);
    // Who saves it: the admin's own user record, from their own database session.
    const user = await this.people.run(req, async ({ user }) => user);
    const row = await this.store.publish(document, input, user);
    if (row === 'changed') throw documentChanged();
    currentEvent()?.set({
      action: 'legal.publish',
      legal: { document, version: row.version },
    });
    res.status(HttpStatus.CREATED);
    res.setHeader('Location', `/v1/admin/legal-documents/${document}/versions`);
    return { version: row.version, releaseDate: iso(row.release_date) };
  }
}

@Module({
  controllers: [LegalDocumentsController],
  providers: [LegalDocumentsStore],
})
export class LegalDocumentsModule {}
