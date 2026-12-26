#!/usr/bin/env node
// The private tickets of security risks (the project repository's daily workflow):
//
//   node security-fields.mjs [--dry-run] [--root <monorepo checkout>] [--repo <owner/name>]
//
// A register entry with Category security names its private ticket in its title. That ticket holds the
// fields the public entry leaves out, as "- <Field>: <value>" lines, checked as a full entry's are
// (checkTicketFields in docs-check/risks.mjs). While something is missing or wrong, one comment on the
// ticket lists it, kept up to date; once it is fixed, that comment says so. The job never edits the
// ticket's own text.
import { checkTicketFields, isSecurity } from '../docs-check/risks.mjs';
import {
  JobError,
  findMarked,
  github,
  marker,
  parseArgs,
  quote,
  runJob,
} from './github.mjs';
import { loadDecisionIds, loadRegister } from './register.mjs';

const KIND = 'security-fields';
const TICKET_OF = /^Security risk, details in project#(\d+)$/;

export const problemsBody = (entry, problems) =>
  [
    marker(KIND, entry.id),
    `This ticket holds the private fields of ${entry.id}. They need fixing:`,
    '',
    ...problems.map((p) => `- [ ] ${quote(p)}`),
    '',
    'The format is under "Columns" in docs/risks/register.md in He-Is-Real/monorepo: one "- <Field>: <value>" line for each cell that the public row leaves empty, in the order under "A security risk" there; Warning sign may be left out. This comment is updated once a day until they pass.',
  ].join('\n');

export const fixedBody = (entry) =>
  [
    marker(KIND, entry.id),
    `Done: this ticket holds every private field of ${entry.id}, and they pass the register's checks.`,
  ].join('\n');

function checkOne(client, entry, registerIds) {
  const number = entry.title.match(TICKET_OF)?.[1];
  if (!number)
    throw new JobError(
      `${entry.id} is a security entry whose title names no ticket; pnpm docs:check fails on it too`,
    );
  const ticket = client.ticket(number);
  const problems = [];
  checkTicketFields(entry, ticket.body, (m) => problems.push(m), {
    registerIds,
  });
  const existing = findMarked(client.comments(number), KIND, entry.id);
  const body = problems.length
    ? problemsBody(entry, problems)
    : fixedBody(entry);
  console.log(
    `${entry.id}: #${number} ${problems.length ? `has ${problems.length} problems` : 'passes'}`,
  );
  if (existing) {
    if (existing.body.trim() !== body)
      client.editComment(existing.id, body, number);
  } else if (problems.length) client.comment(number, body);
}

await runJob('security-fields', () => {
  const opts = parseArgs(process.argv.slice(2));
  const { entries } = loadRegister(opts.root);
  const registerIds = loadDecisionIds(opts.root);
  const client = github(opts.repo, { dryRun: opts.dryRun });
  const security = entries.filter(isSecurity);
  console.log(`${security.length} security risks`);
  for (const entry of security) checkOne(client, entry, registerIds);
});
