#!/usr/bin/env node
// `pnpm delivery-status [ticket...]`: rewrites the table in docs/delivery-status.md from the EPICs in the
// private project repository. Run it on your branch and commit the page with your change.
//
// - It uses your own `gh` sign-in. CI has no access to private tickets, so CI can't run or check it.
// - This repository is public. Print only a feature EPIC's title, sentence, status and percentage: never a
//   ticket, and never the title of an EPIC of another category.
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
        subIssues(first: ${MAX_TICKETS}) { nodes { number state stateReason } }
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

const category = (epic) => {
  const found = epic.labels.nodes.filter((l) => CATEGORIES.includes(l.name));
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

function progress(epic, closing) {
  if (epic.state === 'CLOSED' || closing.has(epic.number))
    return ['✅ Done', 100];
  const tickets = epic.subIssues.nodes.filter((t) => !cancelled(t));
  const done = tickets.filter(
    (t) => t.state === 'CLOSED' || closing.has(t.number),
  ).length;
  if (done === 0) return ['⚪ Not started', 0];
  if (done === tickets.length) return ['🟡 Last check', 100];
  return ['🟡 Being built', Math.floor((100 * done) / tickets.length)];
}

const cell = (text) => text.replaceAll('|', '\\|');

function table(epics, closing) {
  const shown = epics.filter(
    (epic) => category(epic) === 'feature' && !cancelled(epic),
  );
  return [
    '| EPIC | Status | Tickets done | What it gives people |',
    '| --- | --- | --- | --- |',
    ...shown.map((epic) => {
      const [status, percent] = progress(epic, closing);
      return `| ${cell(epic.title)} | ${status} | ${percent}% | ${cell(sentence(epic))} |`;
    }),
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
