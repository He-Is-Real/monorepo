// The risk register as the ticket jobs read it: from a checkout of this repository (`--root`, by default
// the checkout these scripts are in), failing when the file can't be read or breaks its own format: a
// misspelt field would otherwise look like a risk with nothing due.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RISKS, checkRisks, isSecurity } from '../docs-check/risks.mjs';
import { lf, parseRegister } from '../docs-check/text.mjs';
import { JobError } from './github.mjs';

const HERE = fileURLToPath(new URL('../../..', import.meta.url));
const DECISIONS = 'docs/decisions/register.md';
const PUBLIC = 'https://github.com/He-Is-Real/monorepo/blob/main';

export function loadRegister(root = HERE) {
  const problems = [];
  const register = checkRisks({
    root,
    fail: (where, message) => problems.push(`${where}: ${message}`),
    registerIds: loadDecisionIds(root),
    skipLinks: true,
  });
  if (!register) throw new JobError(`can't read ${join(root, RISKS)}`);
  if (problems.length)
    throw new JobError(
      `${RISKS} breaks its format; pnpm docs:check shows the same:\n${problems.join('\n')}`,
    );
  return register;
}

/** Every decision id in docs/decisions/register.md, for the Decided field's check. */
export function loadDecisionIds(root = HERE) {
  const path = join(root, DECISIONS);
  if (!existsSync(path)) throw new JobError(`can't read ${path}`);
  const rows = parseRegister(lf(readFileSync(path, 'utf8')).split('\n'));
  return new Map(rows.map((r) => [r.id, r]));
}

const TICKET_OF = /^Security risk, details in project#(\d+)$/;

/** The number of the private ticket that a security entry names in its title. */
export function privateTicketOf(entry) {
  const number = isSecurity(entry) && entry.title.match(TICKET_OF)?.[1];
  if (!number)
    throw new JobError(
      `${entry.id} is a security entry whose title names no ticket; pnpm docs:check fails on it too`,
    );
  return number;
}

/** The entry's row in the register on GitHub. */
export const entryLink = (entry) =>
  `${PUBLIC}/${RISKS}#${entry.id.toLowerCase()}`;

/** Today as YYYY-MM-DD in UTC, or --today. */
export const todayOf = (today) =>
  today ?? new Date().toISOString().slice(0, 10);
