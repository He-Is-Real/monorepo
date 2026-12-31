import { Inject, Injectable } from '@nestjs/common';
import { runQuery, SURREAL } from '@heisreal/database';
import type { Surreal } from 'surrealdb';

/**
 * Plan 4e's four legal texts, the sharing principles and the Get ready page's two texts
 * (`LegalDocumentName`), and the table each one's versions live in.
 */
const DOCUMENTS = {
  'terms-of-use': 'termsOfUseAgreement',
  'testimony-consent': 'testimonyConsent',
  'social-media-sharing-consent': 'socialMediaSharingConsent',
  'privacy-notice': 'privacyNotice',
  'sharing-principles': 'sharingPrinciples',
  'preparation-guidelines': 'preparationGuidelines',
  'guiding-questions': 'guidingQuestions',
} as const;
export type DocumentName = keyof typeof DOCUMENTS;
export const isDocument = (d: string): d is DocumentName =>
  Object.hasOwn(DOCUMENTS, d);

export interface VersionRow {
  version: number;
  release_date: string;
}

export type VersionWithContent = VersionRow & { content: string };

/** The legal texts' reads (api-public-read's read-only login). */
@Injectable()
export class LegalStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Every version of a text, newest first, and its latest with its words (null: none yet). */
  async document(document: DocumentName): Promise<{
    versions: VersionRow[];
    latest: VersionWithContent | null | undefined;
  }> {
    const results = await runQuery(
      this.db,
      `SELECT record::id(id) AS version, release_date FROM type::table($table)
         ORDER BY version DESC;
       LET $l = fn::legal::latest($table);
       RETURN IF $l = NONE { NONE }
         ELSE { (SELECT record::id(id) AS version, release_date, content FROM ONLY $l) };`,
      { table: DOCUMENTS[document] },
    );
    return {
      versions: results[0] as VersionRow[],
      latest: results[results.length - 1] as
        VersionWithContent | null | undefined,
    };
  }

  /** One version of a text with its words (undefined: no such version), and the latest's number. */
  async version(
    document: DocumentName,
    version: number,
  ): Promise<{ row: VersionWithContent | undefined; latest: unknown }> {
    const results = await runQuery(
      this.db,
      `SELECT record::id(id) AS version, release_date, content
         FROM type::record($table, $version);
       RETURN record::id(fn::legal::latest($table));`,
      { table: DOCUMENTS[document], version },
    );
    const [row] = results[0] as VersionWithContent[];
    return { row, latest: results[results.length - 1] };
  }
}
