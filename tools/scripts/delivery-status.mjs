#!/usr/bin/env node
// `pnpm delivery-status [ticket...]`: rewrites the table in docs/delivery-status.md from the EPICs in the
// private project repository. Run it on your branch and commit the page with your change.
//
// - It uses your own `gh` sign-in. CI has no access to private tickets, so CI can't run or check it.
// - This repository is public. Print only a feature EPIC's title, sentence, status and percentage, and the
//   titles of its tickets whose one category is feature. Any other ticket is only counted, and an EPIC of
//   another category never appears.
// - A ticket labelled bug is left out, so a bug never changes a feature's percentage. Bugs sit in the Bugs EPIC.
// - A ticket closes when its pull request merges, after this script ran. So the tickets named as arguments,
//   and those in a "Closes He-Is-Real/project#<number>" line of this branch's commits, count as done already.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OWNER = 'He-Is-Real';
const REPO = 'project';
const PAGE = 'docs/delivery-status.md';
const START = '<!-- delivery-status:start -->';
const END = '<!-- delivery-status:end -->';
const CATEGORIES = ['feature', 'security', 'bug', 'qol', 'maintenance'];
const MAX_TICKETS = 100; // GitHub's own limit on sub-issues

const QUERY = `query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(first: 50, after: $after, labels: ["EPIC"], orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title body state stateReason
        labels(first: 20) { nodes { name } }
        subIssues(first: ${MAX_TICKETS}) { nodes { number title state stateReason labels(first: 20) { nodes { name } } } }
      }
    }
  }
}`;

const run = (command, args) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

function stop(message) {
  console.error(`delivery-status: ${message}\n${PAGE} is unchanged.`);
  process.exit(1);
}

function readEpics() {
  const epics = [];
  let after = null;
  do {
    const args = ['api', 'graphql', '-f', `query=${QUERY}`];
    args.push('-f', `owner=${OWNER}`, '-f', `repo=${REPO}`);
    if (after) args.push('-f', `after=${after}`);
    const { nodes, pageInfo } = JSON.parse(run('gh', args)).data.repository
      .issues;
    epics.push(...nodes);
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after);
  return epics;
}

function ticketsThisBranchCloses() {
  const closes = new RegExp(
    `\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):? ${OWNER}/${REPO}#(\\d+)`,
    'gi',
  );
  const log = run('git', ['log', '--format=%B', 'origin/main..HEAD']);
  return [...log.matchAll(closes)].map((match) => Number(match[1]));
}

/** The one category label of an EPIC or ticket; undefined when it has none or several. */
const category = (issue) => {
  const found = issue.labels.nodes.filter((l) => CATEGORIES.includes(l.name));
  return found.length === 1 ? found[0].name : undefined;
};

const sentence = (epic) =>
  epic.body
    .replace(/\r\n?/g, '\n')
    .match(/^#+ What it gives people\n+([^\n#].*)$/m)?.[1]
    .trim();

const isBug = (issue) => issue.labels.nodes.some((l) => l.name === 'bug');

const cancelled = (issue) =>
  issue.state === 'CLOSED' &&
  ['NOT_PLANNED', 'DUPLICATE'].includes(issue.stateReason);

/** An EPIC's status, the percentage of its tickets that are done, and its tickets in two lists. */
function progress(epic, closing) {
  const tickets = epic.subIssues.nodes.filter(
    (t) => !cancelled(t) && !isBug(t),
  );
  const isLeft = (t) => t.state === 'OPEN' && !closing.has(t.number);
  const left = tickets.filter(isLeft);
  const done = tickets.filter((t) => !isLeft(t));
  const lists = { left, done };
  if (epic.state === 'CLOSED' || closing.has(epic.number))
    return { status: '✅ Done', percent: 100, ...lists };
  if (!done.length) return { status: '⚪ Not started', percent: 0, ...lists };
  if (!left.length) return { status: '🟡 Last check', percent: 100, ...lists };
  const percent = Math.floor((100 * done.length) / tickets.length);
  return { status: '🟡 Being built', percent, ...lists };
}

const text = (plain) =>
  plain.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function ticketRows(tickets, status) {
  const shown = tickets.filter((ticket) => category(ticket) === 'feature');
  const hidden = tickets.length - shown.length;
  const names = shown.map((ticket) => text(ticket.title));
  if (hidden)
    names.push(
      `<i>${hidden} ${shown.length ? 'more ' : ''}behind the scenes</i>`,
    );
  return names.map(
    (name) => `<tr><td>${name}</td><td nowrap>${status}</td></tr>`,
  );
}

// GitHub ignores a width on a table and lets an inner table stretch the outer one, so these two column
// widths, in pixels, set the size: the inner table fills the outer one, and both fit the 722 pixels an
// upright iPad gives them. A phone scrolls sideways.
const SENTENCE_WIDTH = 246;
const TICKET_WIDTH = 603;

function rows(epic, closing) {
  const { status, percent, left, done } = progress(epic, closing);
  const line = `<tr><td nowrap><b>${text(epic.title)}</b></td><td nowrap>${status}</td><td>${percent}%</td><td>${text(sentence(epic))}</td></tr>`;
  if (!left.length && !done.length) return [line];
  const label = [
    left.length && `${left.length} to do`,
    done.length && `${done.length} done`,
  ];
  return [
    line,
    `<tr><td colspan="4"><details><summary>${label.filter(Boolean).join(' and ')}</summary><table>`,
    `<tr><th align="left" width="${TICKET_WIDTH}">Ticket</th><th align="left">Status</th></tr>`,
    ...ticketRows(left, '⚪ To do'),
    ...ticketRows(done, '✅ Done'),
    '</table></details></td></tr>',
  ];
}

// HTML, because a Markdown table can't hold a fold with a table in it. A blank line would end the HTML.
function table(epics, closing) {
  const shown = epics.filter(
    (epic) => category(epic) === 'feature' && !cancelled(epic),
  );
  return [
    '<table>',
    `<tr><th align="left">EPIC</th><th align="left">Status</th><th align="left">Tickets done</th><th align="left" width="${SENTENCE_WIDTH}">What it gives people</th></tr>`,
    ...shown.flatMap((epic) => rows(epic, closing)),
    '</table>',
  ].join('\n');
}

const root = run('git', ['rev-parse', '--show-toplevel']).trim();
const file = join(root, PAGE);
const page = readFileSync(file, 'utf8');
const [start, end] = [page.indexOf(START), page.indexOf(END)];
if (start < 0 || end < start)
  stop(`the page needs the lines ${START} and ${END}.`);

const named = process.argv.slice(2).map((arg) => Number(arg.replace('#', '')));
if (named.some((n) => !Number.isInteger(n) || n < 1))
  stop('name tickets by number, for example `pnpm delivery-status 12`.');

let branchCloses;
try {
  branchCloses = ticketsThisBranchCloses();
} catch (error) {
  stop(
    `can't read this branch's commits. Run \`git fetch origin main\` first.\n${error.stderr ?? error.message}`,
  );
}

let epics;
try {
  epics = readEpics();
} catch (error) {
  stop(
    `can't read ${OWNER}/${REPO}. Check \`gh auth status\`, and that your account can open it.\n${error.stderr ?? error.message}`,
  );
}

// This output stays on the developer's machine, so it may name any EPIC.
const list = (broken) =>
  broken.map((e) => `\n  #${e.number} ${e.title}`).join('');
const uncategorised = epics.filter((epic) => !category(epic));
if (uncategorised.length)
  stop(
    `each EPIC needs exactly one category label (${CATEGORIES.join(', ')}):${list(uncategorised)}`,
  );
const silent = epics.filter((e) => category(e) === 'feature' && !sentence(e));
if (silent.length)
  stop(
    `each feature EPIC needs a "## What it gives people" heading with one sentence under it:${list(silent)}`,
  );

const misplaced = epics
  .filter((epic) => category(epic) === 'feature')
  .flatMap((epic) => epic.subIssues.nodes.filter(isBug));
if (misplaced.length)
  // Numbers only: a bug's title can describe a security hole, and output gets pasted into public places.
  console.warn(
    `delivery-status: these bugs are in a feature EPIC and are not counted. Move them to the Bugs EPIC: ${misplaced.map((t) => `#${t.number}`).join(', ')}`,
  );

const closing = new Set([...named, ...branchCloses]);
const known = new Set(
  epics.flatMap((e) => [e.number, ...e.subIssues.nodes.map((t) => t.number)]),
);
for (const number of closing)
  if (!known.has(number))
    console.warn(
      `delivery-status: #${number} is in no EPIC, so it changes no percentage. Check the number.`,
    );
const contradictory = epics.filter(
  (epic) =>
    category(epic) === 'feature' &&
    !cancelled(epic) &&
    (epic.state === 'CLOSED' || closing.has(epic.number)) &&
    progress(epic, closing).left.length,
);
if (contradictory.length)
  stop(
    `a closed EPIC still has open tickets. Keep it open, or finish, move or cancel them:${list(contradictory)}`,
  );

const next = `${page.slice(0, start)}${START}\n<!-- prettier-ignore-start -->\n\n${table(epics, closing)}\n\n<!-- prettier-ignore-end -->\n${page.slice(end)}`;
if (next === page) console.log(`${PAGE} is already up to date.`);
else {
  writeFileSync(file, next);
  console.log(`${PAGE} is updated. Commit it with your change.`);
}
