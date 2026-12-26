#!/usr/bin/env node
// Fails a pull request whose description doesn't say which ticket it belongs to. CI pipes the description in
// (the ticket-line job in ci.yml); PR_AUTHOR is who opened it.
//
// It reads only the public description, so it can't tell whether the ticket exists or the reason is a good
// one: the reviewer does that.
import { readFileSync } from 'node:fs';

const TICKET = 'He-Is-Real/project#';
// GitHub allows no person a name with brackets, so nobody can pose as one of these.
const UPDATE_BOTS = ['renovate[bot]', 'dependabot[bot]'];

if (UPDATE_BOTS.includes(process.env.PR_AUTHOR)) {
  console.log('Ticket line: not needed for an automatic dependency update.');
  process.exit(0);
}

const lines = readFileSync(0, 'utf8')
  .replace(/\r\n?/g, '\n')
  .replace(/<!--[\s\S]*?(-->|$)/g, '')
  .replace(/^ *```[\s\S]*?(^ *```|(?![\s\S]))/gm, '')
  .split('\n')
  .map((line) => line.trim());

// Left as the template or the message below shows it: <number>, <reason>, or an issue without its number.
const UNFILLED = /<(number|reason)>|issue #(?!\d)/i;

const found = lines.find(
  (line) =>
    new RegExp(`^(Closes|Part of) ${TICKET}\\d+\\b`, 'i').test(line) ||
    (/^No ticket: *[^\s<]/i.test(line) && !UNFILLED.test(line)),
);

if (found) {
  console.log(`Ticket line: ${found}`);
} else {
  console.error(`The pull request's description needs one of these, on a line of its own:

  Closes ${TICKET}<number>     it finishes the ticket
  Part of ${TICKET}<number>    more pull requests follow
  No ticket: <reason>                     why it needs none

From outside the team, give your public issue: "No ticket: public issue #<number>" (CONTRIBUTING.md).
Planned work, anything visitors or staff would notice, and every security fix need a ticket.
Edit the description, then re-run this job, or push a commit if you can't: it reads the description afresh.`);
  process.exit(1);
}
