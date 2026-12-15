import { Inject, Injectable } from '@nestjs/common';
import {
  retryOnConflict,
  requireWritten,
  runQuery,
  SURREAL,
} from '@heisreal/database';
import type { RecordId, Surreal } from 'surrealdb';
import type { CurrentThemes, ThemeChanges } from './theme-picture';

/** Everything the page and the save read, in one query (one snapshot). */
const CURRENT_SQL = `
  RETURN (SELECT VALUE version FROM ONLY themeCatalog:current) ?? 0;
  SELECT record::id(id) AS id, name FROM themeCategory;
  SELECT record::id(id) AS id, name, highlighted, record::id(category) AS category FROM theme;`;

/**
 * SaveThemes in one transaction: the version still the one the page loaded, then the
 * difference, then the version + 1 naming the admin (themeCatalog_check refuses a save without one).
 * Deleting a theme takes it off every story (theme_delete); deleting a category moves any theme
 * still in it to Other (themeCategory_delete), both in this same transaction.
 */
const SAVE_SQL = `BEGIN TRANSACTION;
  LET $v = (SELECT VALUE version FROM ONLY themeCatalog:current) ?? 0;
  IF $v != $version { THROW 'themes_cmd:stale_version' };
  FOR $c IN $createCategories {
    CREATE type::record('themeCategory', $c.id) CONTENT { name: $c.name } RETURN NONE;
  };
  FOR $c IN $renameCategories {
    UPDATE type::record('themeCategory', $c.id) SET name = $c.name RETURN NONE;
  };
  FOR $t IN $createThemes {
    CREATE type::record('theme', $t.id) CONTENT {
      name: $t.name, category: type::record('themeCategory', $t.category),
      highlighted: $t.highlighted
    } RETURN NONE;
  };
  FOR $t IN $updateThemes {
    UPDATE type::record('theme', $t.id) SET name = $t.name,
      category = type::record('themeCategory', $t.category),
      highlighted = $t.highlighted RETURN NONE;
  };
  FOR $id IN $deleteThemes { DELETE type::record('theme', $id) };
  FOR $id IN $deleteCategories { DELETE type::record('themeCategory', $id) };
  UPSERT ONLY themeCatalog:current SET changedBy = $user, changedByRole = $role
    RETURN version;
  COMMIT TRANSACTION;`;

/** The theme catalogue: its categories and themes, and their version. */
@Injectable()
export class ThemesStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /** Every category and theme, and the version, in one snapshot. */
  async current(): Promise<CurrentThemes & { version: number }> {
    const [version, categories, themes] = (await runQuery(
      this.db,
      CURRENT_SQL,
    )) as [number, CurrentThemes['categories'], CurrentThemes['themes']];
    return { version, categories, themes };
  }

  /** How many stories (any status) carry each theme, by theme id. */
  async storyCounts(): Promise<Map<string, number>> {
    const [refs] = (await runQuery(
      this.db,
      'SELECT VALUE themeRefs.map(|$t| record::id($t)) FROM story',
    )) as [string[][]];
    const used = new Map<string, number>();
    for (const id of refs.flat()) used.set(id, (used.get(id) ?? 0) + 1);
    return used;
  }

  /**
   * Writes `changes` at `version` (see SAVE_SQL), naming `user` and their `role`; answers the new
   * version, or `stale` when anyone saved since, including at the same moment. A conflict that
   * outlasts the retries says nothing about another save, so it is thrown: the normal error.
   */
  async save(
    changes: ThemeChanges,
    who: { version: number; user: RecordId; role: string | undefined },
  ): Promise<{ version: number } | 'stale'> {
    let results: unknown[];
    try {
      // A deleted theme's fence (fence:theme-<id>) conflicts with a story adding it at the same
      // moment; the retry sees that story and takes the theme off it. Another admin's save at
      // the same moment fails the version check on the retry instead.
      results = (await retryOnConflict(
        () => runQuery(this.db, SAVE_SQL, { ...changes, ...who }),
        { record: 'themeCatalog:current' },
      )) as unknown[];
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes('themes_cmd:stale_version')) return 'stale';
      throw err;
    }
    return requireWritten<{ version: number }>(
      results[results.length - 2], // the UPSERT's; COMMIT is last
      'themes',
    );
  }
}
