import { Inject, Injectable } from '@nestjs/common';
import { isPublished, runQuery, SURREAL } from '@heisreal/database';
import {
  groupThemes,
  type ThemeCategory,
  THEMES_SQL,
  type ThemeRow,
} from '@heisreal/story-cards';
import type { Surreal } from 'surrealdb';

/**
 * One probe per theme for whether a published story uses it, each a top-level statement
 * with the id bound ($t0, $t1, ...), at most one match through `story_theme_ids`. Only top
 * level: inside a closure 3.2.4 iterates the whole table instead (Codex, #67).
 */
function themeProbes(ids: string[]): {
  statements: string[];
  vars: Record<string, string>;
} {
  return {
    statements: ids.map(
      (_, i) =>
        `SELECT VALUE id FROM story WHERE themeIds CONTAINS $t${i} AND ${isPublished()} LIMIT 1`,
    ),
    vars: Object.fromEntries(ids.map((id, i) => [`t${i}`, id])),
  };
}

/** The themes' reads (api-public-read's read-only login). */
@Injectable()
export class ThemesStore {
  constructor(@Inject(SURREAL) private readonly db: Surreal) {}

  /**
   * The themes a visitor sees, grouped by category: highlighted themes always (one with no
   * story yet still shows), others only once a published story uses them.
   */
  async shown(): Promise<ThemeCategory[]> {
    const [categories, themes] = (await runQuery(this.db, THEMES_SQL)) as [
      { id: string; name: string }[],
      ThemeRow[],
    ];
    // Only the themes that aren't highlighted need a probe.
    const others = themes.filter((t) => !t.highlighted).map((t) => t.id);
    const { statements, vars } = themeProbes(others);
    const found = statements.length
      ? ((await runQuery(this.db, statements.join(';\n'), vars)) as unknown[][])
      : [];
    const used = new Set(others.filter((_, i) => found[i].length > 0));
    return groupThemes(
      categories,
      themes,
      (t) => t.highlighted || used.has(t.id),
    );
  }
}
