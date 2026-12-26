#!/usr/bin/env node
// Review tickets for risks whose review fell due (the project repository's daily workflow):
//
//   node review-due.mjs [--dry-run] [--root <monorepo checkout>] [--repo <owner/name>] [--today YYYY-MM-DD]
//
// A risk is due when its Review date has passed, or the ticket named in "when project#N is done" is
// closed, by a pull request or by hand. It is also due when a ticket its Links name closed as completed:
// the risk may be gone. A ticket closed as "not planned" is an accepted bug, and its entry stays (TK9).
// A Last reviewed on or after the due date clears it.
// Each risk has at most one review ticket ever, found in any state by the marker its text starts with, or by its
// title "Risk review: RISK-NNN". The job opens it when there is none and reopens it when it is closed and the risk is due. It
// comments once for each new reason, keyed by its date and ticket, never once a day.
import { reviewDue } from '../docs-check/risk-markers.mjs';
import { REVIEW_TICKET, value } from '../docs-check/risks.mjs';
import { ensureLabel, github, marker, parseArgs, runJob } from './github.mjs';
import { entryLink, loadRegister, todayOf } from './register.mjs';

export const LABEL = {
  name: 'needs human input',
  color: 'd93f0b',
  description:
    'Waits for a human engineer or the owner; the text says whose, and for what',
};
const KIND = 'risk-review';
export const titleOf = (id) => `Risk review: ${id}`;
const isReviewOf = (ticket, id) =>
  ticket.title === titleOf(id) ||
  ticket.body?.startsWith(`<!-- ticket-jobs:${KIND} ${id} due `);

// "when project#N is done": the date each named ticket closed, read from the ticket itself.
function closedOn(client, entries) {
  const closed = new Map();
  for (const e of entries) {
    const t = value(e, 'Review').match(REVIEW_TICKET);
    if (!t || closed.has(t[1])) continue;
    const ticket = client.ticket(t[1]);
    if (ticket.state === 'closed' && ticket.closed_at)
      closed.set(t[1], ticket.closed_at.slice(0, 10));
  }
  return closed;
}

/**
 * Why the risk is due, oldest first: its Review, then each linked ticket that closed as completed after
 * the owner last looked. `key` names the reason in the marker, so each is said once.
 */
function reasons(entry, { today, closed, tickets }) {
  const found = [];
  const reviewTicket = value(entry, 'Review').match(REVIEW_TICKET)?.[1];
  const due = reviewDue(entry, { today, closedOn: closed });
  if (due)
    found.push({
      due,
      key: due,
      why: reviewTicket
        ? `Its review was due when project#${reviewTicket} was done; that ticket closed on ${due}.`
        : `Its review date, ${due}, has passed.`,
    });
  const linked = new Set(
    [...value(entry, 'Links').matchAll(/\bproject#(\d+)/g)].map((m) => m[1]),
  );
  linked.delete(reviewTicket);
  for (const t of tickets) {
    if (!linked.has(String(t.number)) || t.state !== 'closed') continue;
    if (t.state_reason !== 'completed' || !t.closed_at) continue;
    const on = t.closed_at.slice(0, 10);
    if (value(entry, 'Last reviewed') >= on) continue;
    found.push({
      due: on,
      key: `${on} project#${t.number}`,
      why: `project#${t.number}, which the entry links, closed as completed on ${on}, so the risk may be gone.`,
    });
  }
  return found.sort((a, b) => a.due.localeCompare(b.due));
}

const markerOf = (entry, reason) =>
  marker(KIND, `${entry.id} due ${reason.key}`);

// Said once for each reason: as the body of a new ticket, or as a comment.
const dueText = (entry, reason) =>
  [
    markerOf(entry, reason),
    `${entry.id} ${entry.title} is due for review. ${reason.why} Last reviewed: ${value(entry, 'Last reviewed') || 'never'}.`,
    '',
    `Entry: ${entryLink(entry)}`,
    '',
    "To do: ask the owner to review the risk. Then, in a pull request to He-Is-Real/monorepo, set its Review and Last reviewed to what the owner says, or delete the entry and its markers if the risk is gone, and quote the owner's words in the pull request. Close this ticket once that pull request merges; it reopens when the risk falls due again.",
  ].join('\n');

function keepOne(client, { entry, due }, existing) {
  if (!existing) {
    console.log(`${entry.id}: due ${due[0].key}; opening its review ticket`);
    // Any other reason follows as a comment on the next run.
    client.open({
      title: titleOf(entry.id),
      body: dueText(entry, due[0]),
      labels: [LABEL.name],
    });
    return;
  }
  if (existing.state === 'closed') {
    console.log(`${entry.id}: due; reopening #${existing.number}`);
    client.reopen(existing.number);
  }
  const texts = [
    existing.body,
    ...client.comments(existing.number).map((c) => c.body),
  ];
  for (const reason of due) {
    const said = texts.some((t) => t?.includes(markerOf(entry, reason)));
    console.log(
      `${entry.id}: due ${reason.key}; ${said ? `#${existing.number} already says so` : `commenting on #${existing.number}`}`,
    );
    if (!said) client.comment(existing.number, dueText(entry, reason));
  }
}

await runJob('review-due', () => {
  const opts = parseArgs(process.argv.slice(2));
  const today = todayOf(opts.today);
  const { entries } = loadRegister(opts.root);
  const client = github(opts.repo, { dryRun: opts.dryRun });
  const tickets = client.tickets();
  const closed = closedOn(client, entries);
  const due = entries
    .map((entry) => ({
      entry,
      due: reasons(entry, { today, closed, tickets }),
    }))
    .filter((d) => d.due.length);
  console.log(
    `${entries.length} risks, ${due.length} due for review on ${today}`,
  );
  if (!due.length) return;
  ensureLabel(client, LABEL);
  for (const risk of due) {
    // The oldest, if a person ever opened a second one by hand.
    const existing = tickets
      .filter((t) => isReviewOf(t, risk.entry.id))
      .sort((a, b) => a.number - b.number)[0];
    keepOne(client, risk, existing);
  }
});
