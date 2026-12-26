#!/usr/bin/env node
// What a pull request's description says about the risk register (docs/risks/register.md). CI pipes
// the description in (the ticket-line job in ci.yml); PR_AUTHOR is who opened it.
//
//   node tools/scripts/pr-risk-line.mjs --base <git ref> [--root <dir>] < description.md
//
// Two checks, against the merge base of --base and the working tree:
// - A changed file that holds a "risk: RISK-NNN" marker (now or on the merge base) needs the line
//   "Risk: RISK-NNN kept", or "Risk: RISK-NNN changed" with that entry changed in the same pull request.
// - "Closes He-Is-Real/project#N" needs every entry on the merge base that links project#N to change
//   or be deleted in the same pull request. "Risk: RISK-NNN changed" also covers a deleted entry.
// Automatic dependency updates need neither, as in pr-ticket-line.mjs.
import { fileURLToPath } from 'node:url';
import { RISKS, readRisks, tickets } from './docs-check/risks.mjs';
import {
  changedFiles,
  mergeBaseOf,
  risksAt,
  touchedRisks,
} from './docs-check/since-base.mjs';
import { UPDATE_BOTS, readDescription } from './pr-description.mjs';

const args = process.argv.slice(2);
const opt = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const root = opt('--root') ?? fileURLToPath(new URL('../..', import.meta.url));
const base = opt('--base');

if (UPDATE_BOTS.includes(process.env.PR_AUTHOR)) {
  console.log('Risk lines: not needed for an automatic dependency update.');
  process.exit(0);
}
if (!base) {
  console.error('pr-risk-line.mjs: --base <git ref> is required');
  process.exit(2);
}

const lines = readDescription();
const mergeBase = mergeBaseOf(root, base);
const changed = changedFiles(root, mergeBase);
const was = risksAt(root, mergeBase);
const now = readRisks(root) ?? { entries: [] };
const textNow = new Map(now.entries.map((e) => [e.id, e.text]));
const entryChanged = (id) =>
  textNow.get(id) !== was.entries.find((e) => e.id === id)?.text;

const said = new Map(); // RISK-NNN -> kept | changed
for (const line of lines) {
  const m = line.match(/^Risk: (RISK-\d{3}) (kept|changed)\b/i);
  if (m) said.set(m[1].toUpperCase(), m[2].toLowerCase());
}

const errors = [];
for (const [id, files] of touchedRisks(root, mergeBase, changed)) {
  const what = said.get(id);
  if (!what)
    errors.push(
      `This pull request changes ${files.join(', ')}, which ${files.length > 1 ? 'mark' : 'marks'} ${id}. Add a line of its own to the description: "Risk: ${id} kept" if the risk stays as the owner decided, or "Risk: ${id} changed" with ${id} in ${RISKS} updated to the owner's newer words in this pull request (RR3).`,
    );
  else if (what === 'changed' && !entryChanged(id))
    errors.push(
      `The description says "Risk: ${id} changed", but ${id} in ${RISKS} is unchanged. Update the entry to the owner's newer words, or delete it when the risk is gone, in this pull request; or write "Risk: ${id} kept" (RR3).`,
    );
}

const closes = new Set(
  lines.flatMap(
    (l) => l.match(/^Closes He-Is-Real\/project#(\d+)\b/i)?.[1] ?? [],
  ),
);
for (const e of was.entries) {
  const ticket = tickets(e).find((n) => closes.has(n));
  if (ticket && !entryChanged(e.id))
    errors.push(
      `This pull request closes project#${ticket}, which ${e.id} in ${RISKS} links. In this pull request, delete ${e.id} and its markers if the risk is gone, or update its words, Status or Review (RR14).`,
    );
}

if (errors.length) {
  for (const e of errors) console.error(e);
  console.error(
    'Edit the description, then re-run this job, or push a commit if you cannot: it reads the description afresh.',
  );
  process.exit(1);
}
console.log(
  said.size
    ? `Risk lines: ${[...said].map(([id, w]) => `${id} ${w}`).join(', ')}`
    : 'Risk lines: no marked file or linked ticket in this change.',
);
