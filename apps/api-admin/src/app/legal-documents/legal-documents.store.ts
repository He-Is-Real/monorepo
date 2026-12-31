import { Inject, Injectable } from '@nestjs/common';
import {
  requireWritten,
  retryOnConflict,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import type { RecordId, Surreal } from 'surrealdb';

/**
 * Plan 4e's four legal texts, the sharing principles and the Get ready page's two texts
 * (`LegalDocumentName`), and the table each one's versions live in.
 */
export const DOCUMENTS = {
  'terms-of-use': 'termsOfUseAgreement',
  'testimony-consent': 'testimonyConsent',
  'social-media-sharing-consent': 'socialMediaSharingConsent',
  'privacy-notice': 'privacyNotice',
  'sharing-principles': 'sharingPrinciples',
  'preparation-guidelines': 'preparationGuidelines',
  'guiding-questions': 'guidingQuestions',
} as const;
export type DocumentName = keyof typeof DOCUMENTS;

/** One version, as listed. */
export interface VersionRow {
  version: number;
  release_date: string;
}

/**
 * The legal texts' versions, each immutable (the database refuses a change or a delete,
 * whoever asks): read them, and save the next one.
 */
@Injectable()
export class LegalDocumentsStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Every version, newest first, and the latest with its text (none if there is no version). */
  async versions(document: DocumentName): Promise<{
    versions: VersionRow[];
    latest: (VersionRow & { content: string }) | null | undefined;
  }> {
    const [versions, latest] = (await runQuery(
      this.db,
      `SELECT record::id(id) AS version, release_date FROM type::table($table)
         ORDER BY version DESC;
       LET $l = fn::legal::latest($table);
       RETURN IF $l = NONE { NONE }
         ELSE { (SELECT record::id(id) AS version, release_date, content FROM ONLY $l) };`,
      { table: DOCUMENTS[document] },
    ).then((r) => [r[0], r[r.length - 1]])) as [
      VersionRow[],
      (VersionRow & { content: string }) | null | undefined,
    ];
    return { versions, latest };
  }

  /**
   * Saves `content` as version `version` of `document`, naming `user` as its publisher; the
   * database sets its release date. `changed` when it is refused: the database refuses a version
   * that isn't one after the latest (`legal_version_number`), or the number is already taken.
   * Two admins saving one number at once conflict at commit, and the loser's retry is refused
   * that way. A conflict that outlasts the retries is thrown: the normal error.
   */
  async publish(
    document: DocumentName,
    input: { version: number; content: string },
    user: RecordId,
  ): Promise<VersionRow | 'changed'> {
    let results: unknown[];
    try {
      results = await retryOnConflict(
        () =>
          runQuery(
            this.db,
            `BEGIN TRANSACTION;
         LET $row = (CREATE ONLY type::record($table, $version)
             CONTENT { content: $content, publishedBy: $user }
           RETURN record::id(id) AS version, release_date, id);
         IF $row = NONE { THROW 'the legal text version was not written' };
         $row;
         COMMIT TRANSACTION;`,
            {
              table: DOCUMENTS[document],
              version: input.version,
              content: input.content,
              user,
            },
          ),
        { record: `${DOCUMENTS[document]}:${input.version}` },
      );
    } catch (err) {
      if (isSaveRefusal(err)) return 'changed';
      throw err;
    }
    return requireWritten<VersionRow>(
      results[results.length - 2],
      'legal text version',
    );
  }
}

function isSaveRefusal(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    /\blegal_version_number:/.test(message) || /already exists/.test(message)
  );
}
