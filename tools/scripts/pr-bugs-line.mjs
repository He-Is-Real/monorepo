#!/usr/bin/env node
// Fails a pull request written by an agent whose description doesn't say which bugs were found and left. CI
// pipes the description in (the ticket-line job in ci.yml); PR_AUTHOR is who opened it. A description no agent
// signed needs no line, and CI skips the check for forks: the line isn't in the template, so a person from
// outside the team can't know about it.
//
// It can't tell whether "none" is true: the reviewer does that (the triaging-bugs skill).
import {
  UPDATE_BOTS,
  descriptionLines,
  readRawDescription,
} from './pr-description.mjs';

const START = 'Bugs found and not fixed:';

const raw = readRawDescription();
const lines = descriptionLines(raw);

// The WORK-008 label, or the line Claude Code adds by itself.
const byAgent = lines.some(
  (line) =>
    /^\S.* on behalf of \S/.test(line) ||
    /Generated with \[?Claude Code\b/i.test(line),
);

if (UPDATE_BOTS.includes(process.env.PR_AUTHOR) || !byAgent) {
  console.log('Bugs line: not needed, no agent signed this description.');
  process.exit(0);
}

// Numbers alone: GitHub takes "fixed: owner/repo#1" as an order to close that ticket on merge.
const ANSWER = /^(none|\d+((, *| and )\d+)*)\.?$/i;

// The description becomes the commit message as written, so an example in a code block would close a ticket too.
const CLOSES = /\bnot fixed:?\s*(\S*#\d|\S*\/issues\/\d)/i;

const found = lines.filter((line) =>
  line.toLowerCase().startsWith(START.toLowerCase()),
);

if (
  !CLOSES.test(raw) &&
  found.length === 1 &&
  ANSWER.test(found[0].slice(START.length).trim())
) {
  console.log(found[0]);
} else {
  console.error(`An agent wrote this pull request, so its description needs one of these, once, on a line of its own:

  ${START} none
  ${START} 231, 240     the ticket numbers alone

Leave out "#" and "He-Is-Real/project#": after the word "fixed:", GitHub would close that ticket on merge,
even from an example in a code block.

Every bug you saw and did not fix has a ticket first (the triaging-bugs skill).
Edit the description, then re-run this job: it reads the description afresh.`);
  process.exit(1);
}
