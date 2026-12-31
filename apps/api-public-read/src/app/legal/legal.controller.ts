import {
  Controller,
  Get,
  HttpStatus,
  Module,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ProblemException } from '@heisreal/http';
import type { Response } from 'express';
import { collectionETag, representationETag, withETag } from '../caching';
import { isDocument, LegalStore, type VersionRow } from './legal.store';

/** A version number in the path: 0, 1, 2... */
const VERSION = /^(0|[1-9][0-9]{0,8})$/;

/** `LegalDocumentVersion`. */
const versionOf = (r: VersionRow) => ({
  version: r.version,
  releaseDate: new Date(r.release_date).toISOString(),
});

const noQuery = (query: Record<string, unknown>) => {
  const name = Object.keys(query)[0];
  if (name !== undefined) {
    throw new ProblemException(
      HttpStatus.BAD_REQUEST,
      'validation_failed',
      'Validation failed',
      undefined,
      [
        {
          pointer: `/${name}`,
          code: 'unknown_parameter',
          message: 'This route takes no query parameters.',
        },
      ],
    );
  }
};

const notFound = (what: string) =>
  new ProblemException(
    HttpStatus.NOT_FOUND,
    'not_found',
    'Not found',
    `${what} doesn’t exist.`,
  );

/**
 * api-public-read.yaml, tag Legal (plan 4e): the four legal texts, the sharing principles and the Get
 * ready texts, each a series of versions
 * numbered from 0 and kept for ever, unchanged. The latest is in force (a saved version takes
 * effect at once). Reference data anyone may read; never who saved a version (the audit log is
 * api-admin's).
 */
@Controller('v1/legal')
export class LegalController {
  constructor(private readonly legal: LegalStore) {}

  /**
   * One legal text: its latest version with its words, and every version, newest first, without
   * words (the "Previous versions" lists on /privacy and /terms).
   */
  @Get('documents/:document')
  async getDocument(
    @Param('document') document: string,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ) {
    noQuery(query);
    if (!isDocument(document)) throw notFound('That legal text');
    const { versions, latest } = await this.legal.document(document);
    // Every environment has version 0 of each text (data/0002, 0004); fail closed without one.
    if (!latest) throw notFound('That legal text');
    const body = {
      document,
      latest: { ...versionOf(latest), content: latest.content },
      versions: versions.map(versionOf),
    };
    return withETag(res, body, collectionETag(body));
  }

  /**
   * One version of a legal text, by its number, with its words (/privacy/versions/<n>, and the
   * version a person agreed to, for the redline from it to the latest).
   */
  @Get('documents/:document/versions/:version')
  async getDocumentVersion(
    @Param('document') document: string,
    @Param('version') version: string,
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) res: Response,
  ) {
    noQuery(query);
    if (!isDocument(document) || !VERSION.test(version)) {
      throw notFound('That version');
    }
    const { row, latest } = await this.legal.version(document, Number(version));
    if (!row) throw notFound('That version');
    const body = {
      document,
      ...versionOf(row),
      content: row.content,
      latest: latest === row.version,
    };
    return withETag(res, body, representationETag(body));
  }
}

@Module({ controllers: [LegalController], providers: [LegalStore] })
export class LegalModule {}
