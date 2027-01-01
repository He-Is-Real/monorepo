import { writeFileSync } from 'node:fs';
import type { SurrealQueryable } from 'surrealdb';
import { RefusedError } from '../app/config';
import {
  type AiConfig,
  checkAiConfig,
  PRIVATE_FILES,
} from '../app/private/files';
import { privateFile } from './folder';

/** The saved configuration with the highest version; a tested draft has none. */
const NEWEST_SQL = /* surql */ `
SELECT version, systemPrompt, areas.map(|$a| { key: $a.key, title: $a.title, guidance: $a.guidance }) AS areas,
    model, record::id(principles) AS principles
  FROM ratingConfig WHERE version != NONE ORDER BY version DESC LIMIT 1`;

/**
 * Writes the database's newest saved configuration to ai-config.json in `dir`, replacing it, and
 * answers its version. Only a configuration the next reset will accept is written.
 */
export async function saveNewestConfig(
  db: SurrealQueryable,
  dir: string,
): Promise<number> {
  const [[newest]] = await db
    .query<[(AiConfig & { version: number })[]]>(NEWEST_SQL)
    .json()
    .collect();
  if (!newest)
    throw new RefusedError('the database has no saved configuration');
  const { version, systemPrompt, areas, model, principles } = newest;
  const config = checkAiConfig({ systemPrompt, areas, model, principles });
  writeFileSync(
    privateFile(dir, PRIVATE_FILES.aiConfig),
    `${JSON.stringify(config, null, 2)}\n`,
  );
  return version;
}
