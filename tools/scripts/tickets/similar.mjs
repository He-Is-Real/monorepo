#!/usr/bin/env node
// The duplicate finder: the project repository's tickets that use many of the same words.
//
//   pnpm bugs:similar "<words>"                 before filing: prints up to five close tickets
//   node similar.mjs --issue <n> [--dry-run]    when ticket n opens (the project repository's workflow):
//                                               one comment listing them, and the label "possible duplicate"
//
// It never closes a ticket: a person closes a repeat with GitHub's "Close as duplicate". A ticket gets
// one such comment, however often the job runs. --repo <owner/name> reads another repository.
import { words as wordsOf, closest, ticketWords } from './words.mjs';
import {
  JobError,
  ensureLabel,
  findMarked,
  github,
  isFullRegister,
  marker,
  parseArgs,
  quote,
  runJob,
} from './github.mjs';

export const LABEL = {
  name: 'possible duplicate',
  color: 'cfd3d7',
  description: 'The duplicate finder found tickets with many of the same words',
};
const KIND = 'possible-duplicates';

// An EPIC groups tickets on one subject, so its own tickets share its words without repeating it. The full
// risk register repeats the words of every security risk's ticket.
const comparable = (tickets) =>
  tickets.filter(
    (t) => !t.labels?.some((l) => l.name === 'EPIC') && !isFullRegister(t),
  );

const line = ({ ticket, score }) =>
  `- #${ticket.number} ${quote(ticket.title)} (${ticket.state}, score ${score.toFixed(2)})`;

export const commentBody = (matches) =>
  [
    marker(KIND),
    'These tickets use many of the same words as this one:',
    '',
    ...matches.map(line),
    '',
    `If one of them is the same problem, close this ticket with "Close as duplicate" and choose it. If none is, remove the label "${LABEL.name}". Nothing is closed by itself.`,
  ].join('\n');

function onOpened(client, number) {
  const all = client.tickets();
  const ticket = all.find((t) => t.number === number);
  if (!ticket) throw new JobError(`ticket #${number} is not in ${client.repo}`);
  const matches = closest(
    ticketWords(ticket),
    comparable(all).filter((t) => t.number !== number),
  );
  if (!matches.length) return console.log(`#${number}: no close ticket`);
  if (findMarked(client.comments(number), KIND))
    return console.log(`#${number}: already has its comment`);
  console.log(
    `#${number}: close to ${matches.map((m) => `#${m.ticket.number}`).join(', ')}`,
  );
  // The label first: a run that fails after it and runs again still finds no comment, and adds both.
  ensureLabel(client, LABEL);
  client.label(number, LABEL.name);
  client.comment(number, commentBody(matches));
}

function search(client, text) {
  let all;
  try {
    all = client.tickets();
  } catch (error) {
    throw new JobError(
      `can't read ${client.repo} with gh. Run \`gh auth status\`, and check that your account can open ${client.repo}.\n${error.message}`,
    );
  }
  const bag = new Map();
  for (const w of wordsOf(text)) bag.set(w, (bag.get(w) ?? 0) + 1);
  const matches = closest(bag, comparable(all));
  if (!matches.length)
    return console.log(`No ticket in ${client.repo} is close to those words.`);
  console.log(`Tickets in ${client.repo} close to those words, closest first:`);
  for (const { ticket, score } of matches)
    console.log(
      `  #${ticket.number} ${ticket.title} (${ticket.state}, score ${score.toFixed(2)})`,
    );
}

await runJob('similar', () => {
  const opts = parseArgs(process.argv.slice(2));
  const client = github(opts.repo, { dryRun: opts.dryRun });
  if (opts.issue !== undefined) {
    const n = Number(opts.issue);
    if (!Number.isInteger(n) || n < 1)
      throw new JobError('--issue takes a ticket number');
    return onOpened(client, n);
  }
  const text = opts.words.join(' ').trim();
  if (!text)
    throw new JobError(
      'give the words to search for: pnpm bugs:similar "video upload fails"',
    );
  return search(client, text);
});
