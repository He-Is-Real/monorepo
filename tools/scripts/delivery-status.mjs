#!/usr/bin/env node
// `pnpm delivery-status [ticket...]`: rewrites the table in docs/delivery-status.md from the EPICs in the
// private project repository. Run it on your branch and commit the page with your change.
//
// - It uses your own `gh` sign-in. CI has no access to private tickets, so CI can't run or check it.
// - This repository is public. Print only a feature EPIC's title, sentence, status and percentage, and the
//   titles of its unfinished tickets whose one category is feature. Any other unfinished ticket is only
//   counted, and an EPIC of another category never appears.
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

const cancelled = (issue) =>
  issue.state === 'CLOSED' &&
  ['NOT_PLANNED', 'DUPLICATE'].includes(issue.stateReason);

/** An EPIC's status, the percentage of its tickets that are done, and the tickets still to do. */
function progress(epic, closing) {
  if (epic.state === 'CLOSED' || closing.has(epic.number))
    return { status: '✅ Done', percent: 100, left: [] };
  const tickets = epic.subIssues.nodes.filter((t) => !cancelled(t));
  const left = tickets.filter(
    (t) => t.state === 'OPEN' && !closing.has(t.number),
  );
  const done = tickets.length - left.length;
  if (done === 0) return { status: '⚪ Not started', percent: 0, left };
  if (left.length === 0) return { status: '🟡 Last check', percent: 100, left };
  const percent = Math.floor((100 * done) / tickets.length);
  return { status: '🟡 Being built', percent, left };
}

// Titles are plain text, so Markdown signs in them are escaped.
const cell = (text) => text.replace(/[\\|*_`<[\]]/g, '\\$&');

function rows(epic, closing) {
  const { status, percent, left } = progress(epic, closing);
  const shown = left.filter((ticket) => category(ticket) === 'feature');
  const hidden = left.length - shown.length;
  const more = shown.length ? `and ${hidden} more` : hidden;
  return [
    `| **${cell(epic.title)}** | ${status} | ${percent}% | ${cell(sentence(epic))} |`,
    ...shown.map((ticket) => `| &emsp;${cell(ticket.title)} | To do | | |`),
    ...(hidden ? [`| &emsp;_${more} behind the scenes_ | To do | | |`] : []),
  ];
}

function table(epics, closing) {
  const shown = epics.filter(
    (epic) => category(epic) === 'feature' && !cancelled(epic),
  );
  return [
    '| EPIC | Status | Tickets done | What it gives people |',
    '| --- | --- | --- | --- |',
    ...shown.flatMap((epic) => rows(epic, closing)),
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

const closing = new Set([...named, ...branchCloses]);
const known = new Set(
  epics.flatMap((e) => [e.number, ...e.subIssues.nodes.map((t) => t.number)]),
);
for (const number of closing)
  if (!known.has(number))
    console.warn(
      `delivery-status: #${number} is in no EPIC, so it changes no percentage. Check the number.`,
    );
const next = `${page.slice(0, start)}${START}\n<!-- prettier-ignore-start -->\n\n${table(epics, closing)}\n\n<!-- prettier-ignore-end -->\n${page.slice(end)}`;
if (next === page) console.log(`${PAGE} is already up to date.`);
else {
  writeFileSync(file, next);
  console.log(`${PAGE} is updated. Commit it with your change.`);
}
