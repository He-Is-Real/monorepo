// The risk register as the ticket jobs read it: from a checkout of this repository (`--root`, by default
// the checkout these scripts are in), failing when the file can't be read.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RISKS, readRisks } from '../docs-check/risks.mjs';
import { lf, parseRegister } from '../docs-check/text.mjs';
import { JobError } from './github.mjs';

const HERE = fileURLToPath(new URL('../../..', import.meta.url));
const DECISIONS = 'docs/decisions/register.md';
const PUBLIC = 'https://github.com/He-Is-Real/monorepo/blob/main';

export function loadRegister(root = HERE) {
  const register = readRisks(root);
  if (!register) throw new JobError(`can't read ${join(root, RISKS)}`);
  if (!register.next && !register.entries.length)
    throw new JobError(`${RISKS} holds no "Next id:" line and no entries`);
  return register;
}

/** Every decision id in docs/decisions/register.md, for the Decided field's check. */
export function loadDecisionIds(root = HERE) {
  const path = join(root, DECISIONS);
  if (!existsSync(path)) throw new JobError(`can't read ${path}`);
  const rows = parseRegister(lf(readFileSync(path, 'utf8')).split('\n'));
  return new Map(rows.map((r) => [r.id, r]));
}

// GitHub's anchor for a heading: lower case, punctuation dropped, spaces as hyphens.
const anchor = (heading) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, '')
    .replace(/ /g, '-');

/** The entry's heading in the register on GitHub. */
export const entryLink = (entry) =>
  `${PUBLIC}/${RISKS}#${anchor(`${entry.id} ${entry.title}`)}`;

/** Today as YYYY-MM-DD in UTC, or --today. */
export const todayOf = (today) =>
  today ?? new Date().toISOString().slice(0, 10);
