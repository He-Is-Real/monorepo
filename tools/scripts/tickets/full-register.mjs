#!/usr/bin/env node
// The full risk register, as one private ticket (the project repository's workflow, once a day and when a
// security ticket is edited):
//
//   node full-register.mjs [--dry-run] [--root <monorepo checkout>] [--repo <owner/name>] [--today YYYY-MM-DD]
//
// The public register leaves a security risk's name and details out. This job joins each such row with the
// fields in its private ticket and writes every risk, highest real score first, as the whole text of one
// ticket. Nobody edits that ticket: a run puts back a changed text, title or state. A run that can't read a
// source, or finds a field missing or wrong, fails and leaves the last good text.
import {
  COLUMNS,
  checkTicketFields,
  isSecurity,
  scoreOf,
  value,
} from '../docs-check/risks.mjs';
import {
  FULL_REGISTER,
  JobError,
  github,
  isFullRegister,
  marker,
  parseArgs,
  runJob,
} from './github.mjs';
import {
  entryLink,
  loadDecisionIds,
  loadRegister,
  privateTicketOf,
  todayOf,
} from './register.mjs';

const LIMIT = 65536; // GitHub's longest ticket text, in characters
const CHANGED = /^Last changed: .*$/m;
// How wide each column of long text stays, in characters; GitHub squeezes a wide table otherwise.
const WIDTHS = {
  ID: 10,
  Risk: 35,
  Probability: 25,
  'What could happen': 45,
  'Who it affects': 35,
  'How addressed or why left': 50,
  Decided: 30,
  Links: 30,
};

// Text from a ticket or the register, as plain text in a table cell. "project#9" becomes "#9", which GitHub
// links inside the project repository.
const plain = (text) =>
  text
    .replace(/`/g, '')
    .replace(/&/g, '&amp;')
    .replace(/[\\*_[\]<>|~]/g, '\\$&')
    .replace(/@/g, '@\u200b')
    .replace(/(?<![\w/-])project#(\d+)/g, '#$1');

const row = (cells) => `| ${cells.join(' | ')} |`;
const heading = (name) => {
  const pad = Math.max(0, (WIDTHS[name] ?? 0) - name.length);
  return name.replace(/ /g, '&nbsp;') + '&nbsp;'.repeat(pad);
};
const rowOf = (entry) =>
  row([
    `[${entry.id}](${entryLink(entry)})`,
    ...[entry.title, ...COLUMNS.slice(2).map((n) => value(entry, n))].map(
      plain,
    ),
  ]);

const nameOf = (ticket) => {
  const name = ticket.title.replace(/^Accepted risk:\s*/i, '');
  return name.charAt(0).toUpperCase() + name.slice(1);
};

// Every entry, a security one with its private ticket's name and fields.
function fullEntries(client, root) {
  const { entries } = loadRegister(root);
  const registerIds = loadDecisionIds(root);
  const problems = [];
  const all = entries.map((entry) => {
    if (!isSecurity(entry)) return entry;
    const number = privateTicketOf(entry);
    const ticket = client.ticket(number);
    const fail = (m) => problems.push(`${entry.id} (#${number}): ${m}`);
    const merged = checkTicketFields(entry, ticket.body, fail, { registerIds });
    return { ...merged, title: nameOf(ticket) };
  });
  if (problems.length)
    throw new JobError(
      `the full register was left as it was; fix these tickets:\n${problems.join('\n')}`,
    );
  return all.sort((a, b) => scoreOf(b) - scoreOf(a) || a.num - b.num);
}

const textOf = (entries, { today, repo }) =>
  [
    marker(FULL_REGISTER.kind),
    'Every risk in one table, highest score first, with the security details that the public register leaves out. **Keep it private.** This is a page to read, not a task: leave it open.',
    '',
    `Last changed: ${today}. It is checked against its sources once a day and when a security ticket is edited; the [Risk tickets runs](https://github.com/${repo}/actions/workflows/risk-tickets.yml) show the latest check.`,
    '',
    row(COLUMNS.map(heading)),
    row(COLUMNS.map(() => '---')),
    ...entries.map(rowOf),
    '',
    "**To change something,** don't edit this ticket: the next run overwrites it. Change a security risk's details in its own ticket, under Links. Change anything else in [docs/risks/register.md](https://github.com/He-Is-Real/monorepo/blob/main/docs/risks/register.md), which also explains the columns and scores.",
  ].join('\n');

const undated = (text) =>
  String(text ?? '')
    .replace(/\r/g, '')
    .replace(CHANGED, '')
    .trim();

await runJob('full-register', () => {
  const opts = parseArgs(process.argv.slice(2));
  const client = github(opts.repo, { dryRun: opts.dryRun });
  const entries = fullEntries(client, opts.root);
  const body = textOf(entries, {
    today: todayOf(opts.today),
    repo: opts.repo,
  });
  if (body.length > LIMIT)
    throw new JobError(
      `the full register is ${body.length} characters and a ticket holds ${LIMIT}; it needs another home`,
    );
  const { title } = FULL_REGISTER;
  // The oldest, if a person ever made a second one by hand.
  const existing = client
    .tickets()
    .filter(isFullRegister)
    .sort((a, b) => a.number - b.number)[0];
  if (!existing) {
    console.log(`${entries.length} risks; opening the full register`);
    client.open({ title, body, labels: ['security'] });
  } else if (
    undated(existing.body) === undated(body) &&
    existing.title === title &&
    existing.state === 'open'
  )
    console.log(`${entries.length} risks; #${existing.number} is up to date`);
  else {
    console.log(`${entries.length} risks; rewriting #${existing.number}`);
    client.rewrite(existing.number, { title, body });
  }
});
