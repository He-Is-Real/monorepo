import { Inject, Injectable } from '@nestjs/common';
import {
  requireWritten,
  retryOnConflict,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import type { RecordId, Surreal } from 'surrealdb';

/** The settings record as stored: its version, when and by whom it was saved last. */
export interface SettingsRecord {
  version: unknown;
  updatedAt: unknown;
  changedBy?: unknown;
}

/** The submission limits' one record, `submissionSettings:current`. */
@Injectable()
export class SubmissionSettingsStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * The record (null when missing) and the values in force, from fn::settings::submission, so a
   * field the record predates (a setting added later) reads as its default, as everywhere else.
   */
  async read(): Promise<{
    row: SettingsRecord | null;
    values: Record<string, unknown>;
  }> {
    const [row, values] = (await runQuery(
      this.db,
      `SELECT version, updatedAt, changedBy FROM ONLY submissionSettings:current;
       RETURN fn::settings::submission();`,
    )) as [SettingsRecord | null, Record<string, unknown>];
    return { row, values };
  }

  /**
   * Saves every limit at `version`, naming `user` and their `role`; answers the new version.
   * One transaction checks the version and writes: `stale` when someone saved since (two
   * admins saving at once conflict at commit, and the loser's retry finds the new version),
   * `missing` when there is no record. A conflict that outlasts the retries is thrown: the
   * normal error.
   */
  async save(input: {
    settings: Record<string, number>;
    version: number;
    user: RecordId;
    role: string | undefined;
  }): Promise<{ version: number } | 'stale' | 'missing'> {
    let results: unknown[];
    try {
      results = (await retryOnConflict(
        () =>
          runQuery(
            this.db,
            `BEGIN TRANSACTION;
         LET $v = (SELECT VALUE version FROM ONLY submissionSettings:current);
         IF $v = NONE { THROW 'settings_cmd:not_found' };
         IF $v != $version { THROW 'settings_cmd:stale_version' };
         UPDATE ONLY submissionSettings:current
           MERGE object::extend($settings, { changedBy: $user, changedByRole: $role })
           RETURN version;
         COMMIT TRANSACTION;`,
            input,
          ),
        { record: 'submissionSettings:current' },
      )) as unknown[];
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('settings_cmd:not_found')) return 'missing';
      if (message.includes('settings_cmd:stale_version')) return 'stale';
      throw err;
    }
    return requireWritten<{ version: number }>(
      results[results.length - 2], // the UPDATE's; COMMIT is last
      'submission settings',
    );
  }
}
