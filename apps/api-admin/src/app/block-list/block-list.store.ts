import { Inject, Injectable } from '@nestjs/common';
import {
  DatabaseQueryError,
  retryOnConflict,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import type { Surreal } from 'surrealdb';

/** The two lists: emails and IP addresses (`blockedEmail`, `blockedIp`). */
export type Kind = 'emails' | 'ips';
const TABLE: Record<Kind, 'blockedEmail' | 'blockedIp'> = {
  emails: 'blockedEmail',
  ips: 'blockedIp',
};
const FIELD: Record<Kind, 'email' | 'ip'> = { emails: 'email', ips: 'ip' };

/** One entry, as the list reads it. */
export interface BlockedRow {
  value: string;
  addedBy: string | null;
  addedAt: string;
  note: string | null;
}

/**
 * The block list's queries (`blockedEmail`, `blockedIp`). The database's own checks (the value's
 * form, the note's length) are the last word: their refusals are thrown as they are.
 */
@Injectable()
export class BlockListStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Both lists, newest first. */
  async list(): Promise<{ emails: BlockedRow[]; ips: BlockedRow[] }> {
    const [emails, ips] = (await runQuery(
      this.db,
      `SELECT email AS value, addedBy ?? NULL AS addedBy, addedAt, note ?? NULL AS note
         FROM blockedEmail ORDER BY addedAt DESC, value ASC;
       SELECT ip AS value, addedBy ?? NULL AS addedBy, addedAt, note ?? NULL AS note
         FROM blockedIp ORDER BY addedAt DESC, value ASC;`,
    )) as [BlockedRow[], BlockedRow[]];
    return { emails, ips };
  }

  /**
   * Puts `value` on the list unless it is there already (which changes nothing: it keeps its
   * first adder and note). True when this call added it; false when it was listed, including by
   * another Admin at the same moment.
   */
  async add(
    kind: Kind,
    value: string,
    by: string | undefined,
    note: string | undefined,
  ): Promise<boolean> {
    try {
      const [added] = (await retryOnConflict(
        () =>
          runQuery(
            this.db,
            `IF (SELECT VALUE id FROM ONLY type::record($table, $value)) = NONE {
             CREATE type::record($table, $value)
               CONTENT { ${FIELD[kind]}: $value, addedBy: $by, note: $note } RETURN NONE;
             RETURN true;
           } ELSE {
             RETURN false;
           };`,
            { table: TABLE[kind], value, by, note },
          ),
        { record: `${TABLE[kind]}:${value}` },
      )) as [unknown];
      return added === true;
    } catch (err) {
      // Another Admin added the same one at the same moment: it's on the list either way.
      if (
        err instanceof DatabaseQueryError &&
        /already exists/.test(err.message)
      ) {
        return false;
      }
      throw err;
    }
  }

  /**
   * Sets the entry's note (`undefined` clears it), or with `unchanged` only looks the entry up.
   * False when it isn't on the list.
   */
  async changeNote(
    kind: Kind,
    value: string,
    note: string | undefined,
    { unchanged }: { unchanged: boolean },
  ): Promise<boolean> {
    const query = unchanged
      ? `SELECT VALUE id FROM type::record($table, $value);`
      : `UPDATE type::record($table, $value) SET note = $note RETURN VALUE id;`;
    const [changed] = (await runQuery(this.db, query, {
      table: TABLE[kind],
      value,
      note,
    })) as [unknown[]];
    return changed.length > 0;
  }

  /** Off the list, whether or not it was on it. */
  async remove(kind: Kind, value: string): Promise<void> {
    await runQuery(this.db, `DELETE type::record($table, $value);`, {
      table: TABLE[kind],
      value,
    });
  }
}
