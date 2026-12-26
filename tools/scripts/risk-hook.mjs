#!/usr/bin/env node
// Shows the risk register's entries where people and agents work, before CI does. Writes no files, and
// never fails: a broken hook must not stop a read, an edit or a commit.
//
//   node tools/scripts/risk-hook.mjs file        Claude Code PostToolUse hook on Read, Edit and Write
//                                               (.claude/settings.json): when the file holds a
//                                               "risk: RISK-NNN" marker, gives the agent that entry.
//   node tools/scripts/risk-hook.mjs bug-ticket  Claude Code PostToolUse hook on Bash: after
//                                               `gh issue create` with the bug label, reminds the
//                                               agent that the ticket needs a register entry.
//   node tools/scripts/risk-hook.mjs staged      git pre-commit hook (install-hooks.sh): lists the
//                                               entries for staged files that hold a marker.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markersIn } from './docs-check/risk-markers.mjs';
import { RISKS, isSecurity, readRisks, value } from './docs-check/risks.mjs';

// This checkout. A file the agent opens may sit in another worktree; fileHook uses that one's register.
const here = fileURLToPath(new URL('../..', import.meta.url));
const toplevel = (dir) => {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return here;
  }
};

/** What a reader needs before changing code that holds the risk, in a few lines. */
function describe(entry) {
  if (!entry) return undefined;
  if (isSecurity(entry))
    return `${entry.id} ${entry.title} (Status: ${value(entry, 'Status')}, Review: ${value(entry, 'Review')}).`;
  return [
    `${entry.id} ${entry.title}`,
    `  Treatment: ${value(entry, 'Treatment')}; Status: ${value(entry, 'Status')}`,
    `  How addressed or why left: ${value(entry, 'How addressed or why left')}`,
    `  Decided: ${value(entry, 'Decided') || '(not yet)'}`,
    `  Review: ${value(entry, 'Review')}`,
  ].join('\n');
}

const entriesFor = (root, ids) => {
  const register = readRisks(root);
  const byId = new Map((register?.entries ?? []).map((e) => [e.id, e]));
  return [...ids].map(
    (id) => describe(byId.get(id)) ?? `${id}: no entry in ${RISKS}`,
  );
};

const say = (additionalContext) =>
  console.log(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext },
    }),
  );

function fileHook(input) {
  const given = input.tool_input?.file_path;
  if (!given) return;
  const path = isAbsolute(given) ? given : join(input.cwd ?? here, given);
  const root = toplevel(dirname(path));
  const rel = relative(root, path);
  if (rel === RISKS) return;
  const ids = markersIn(rel, readFileSync(path, 'utf8'));
  if (!ids.size) return;
  say(
    [
      `${rel} holds code the risk register covers (${RISKS}):`,
      ...entriesFor(root, ids),
      'An accepted risk stays as the owner decided: do not fix or change it without the owner\'s newer words. A pull request that changes this file says "Risk: <id> kept" or "Risk: <id> changed" on a line of its own; "changed" also updates the entry.',
    ].join('\n'),
  );
}

// `gh issue create … --label bug`, `-l bug` or `--label "bug,security"`.
const BUG_LABEL = /(?:--label|-l)(?:=|\s+)["']?(?:[^"'\s]*,)?bug\b/;

function bugTicketHook(input) {
  const command = input.tool_input?.command ?? '';
  if (!/\bgh\s+issue\s+create\b/.test(command) || !BUG_LABEL.test(command))
    return;
  say(
    `A bug ticket needs an entry in the monorepo's risk register (${RISKS}): a "### RISK-<NNN> <title>" heading with the file's "Next id:", Status open, and Links naming the new ticket as project#<number>. For a ticket labelled security, use the short security entry the file describes. The owner approves the entry's pull request (PRIN-17).`,
  );
}

function stagedHook() {
  const git = (...a) =>
    execFileSync('git', ['-C', here, ...a], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const lines = [];
  for (const file of git(
    'diff',
    '--cached',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=d',
  )
    .split('\0')
    .filter(Boolean)) {
    if (file === RISKS || file.startsWith('docs/')) continue;
    const ids = markersIn(file, git('show', `:${file}`));
    if (ids.size) lines.push(`${file}:`, ...entriesFor(here, ids));
  }
  if (!lines.length) return;
  console.error(
    [
      `risk register: staged files hold code that ${RISKS} covers.`,
      ...lines,
      'The pull request says "Risk: <id> kept" or "Risk: <id> changed" for each (CI checks it).',
    ].join('\n'),
  );
}

try {
  const mode = process.argv[2];
  if (mode === 'staged') stagedHook();
  else {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    if (mode === 'file') fileHook(input);
    else if (mode === 'bug-ticket') bugTicketHook(input);
  }
} catch {
  // Never block: CI holds the same line.
}
