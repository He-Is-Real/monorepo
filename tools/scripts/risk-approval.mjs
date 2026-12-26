#!/usr/bin/env node
// The owner decides risks (PRIN-17): fails a pull request that changes the risk register in a way only
// the owner may approve, unless the owner's latest review approves the current head commit. Run by
// .github/workflows/risk-approval.yml, which reads the reviews with its token in a step of its own and
// runs the base branch's copy of this script, so a pull request cannot loosen the check it is held to.
//
//   node tools/scripts/risk-approval.mjs --base <git ref> --head <sha> --reviews <file>
//     --description <file> [--root <dir>]
//
// The reviews file holds one review per line, as JSON: { "login", "state", "commit_id" }. The
// description file holds the pull request's description.
//
// Needs approval: a new entry; accepting a risk (Treatment accept, or Status accepted on a security
// entry); any change to an entry that was accepted on the merge base, except its Links, and deleting it; deleting any other entry
// unless the description closes a ticket the entry links ("Closes He-Is-Real/project#N"); a changed
// Last reviewed on any entry, since it is the date the owner looked. Other edits pass without it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  FIELDS,
  RISKS,
  SECURITY_FIELDS,
  readRisks,
  tickets,
  value,
} from './docs-check/risks.mjs';
import { descriptionLines } from './pr-description.mjs';
import { mergeBaseOf, risksAt } from './docs-check/since-base.mjs';

const OWNER = JSON.parse(
  readFileSync(new URL('./risk-owner.json', import.meta.url), 'utf8'),
).login;
// Fields anyone may change on an accepted entry: a moved path or a new ticket changes no decision.
const FREE = new Set(['Links']);

const args = process.argv.slice(2);
const opt = (name) =>
  args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const root = opt('--root') ?? fileURLToPath(new URL('../..', import.meta.url));
const [base, head, reviewsFile, descriptionFile] = [
  '--base',
  '--head',
  '--reviews',
  '--description',
].map(opt);
if (!base || !head || !reviewsFile || !descriptionFile) {
  console.error(
    'risk-approval.mjs: --base <git ref>, --head <sha>, --reviews <file> and --description <file> are required',
  );
  process.exit(2);
}

// Tickets the description closes.
const closes = new Set(
  descriptionLines(readFileSync(descriptionFile, 'utf8')).flatMap(
    (l) => l.match(/^Closes He-Is-Real\/project#(\d+)\b/i)?.[1] ?? [],
  ),
);

// A security entry shows no Treatment, so its Status says whether it is accepted.
const accepted = (e) =>
  value(e, 'Treatment') === 'accept' || value(e, 'Status') === 'accepted';

// A deleted entry: an accepted one needs the owner; another needs a ticket it links closed here.
const deletionReason = (old) => {
  if (accepted(old))
    return `${old.id} is accepted and this pull request deletes it`;
  if (tickets(old).some((n) => closes.has(n))) return undefined;
  return `${old.id} is deleted, and the description closes no ticket it links (a "Closes He-Is-Real/project#<number>" line)`;
};

/** Why each change in the register needs the owner, one line per entry. */
function needsOwner(was, now) {
  const before = new Map(was.entries.map((e) => [e.id, e]));
  const kept = new Set(now.entries.map((e) => e.id));
  const reasons = was.entries
    .filter((e) => !kept.has(e.id))
    .flatMap((e) => deletionReason(e) ?? []);
  for (const e of now.entries) {
    const old = before.get(e.id);
    if (!old) {
      reasons.push(`${e.id} is a new entry`);
      continue;
    }
    if (accepted(e) && !accepted(old)) {
      reasons.push(`${e.id} now accepts the risk`);
      continue;
    }
    if (!accepted(old)) {
      if (value(e, 'Last reviewed') !== value(old, 'Last reviewed'))
        reasons.push(`${e.id} says the owner reviewed it (Last reviewed)`);
      continue;
    }
    const changed = [...new Set([...FIELDS, ...SECURITY_FIELDS])].filter(
      (n) => !FREE.has(n) && value(e, n) !== value(old, n),
    );
    if (e.title !== old.title) changed.unshift('title');
    if (changed.length)
      reasons.push(`${e.id} is accepted and its ${changed.join(', ')} changed`);
  }
  return reasons;
}

const mergeBase = mergeBaseOf(root, base);
const reasons = needsOwner(
  risksAt(root, mergeBase),
  readRisks(root) ?? { entries: [] },
);
if (!reasons.length) {
  console.log(
    `Risk approval: not needed; no change in ${RISKS} needs the owner.`,
  );
  process.exit(0);
}

// The owner's latest review that decides something (COMMENTED and PENDING decide nothing).
const reviews = readFileSync(reviewsFile, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l));
const latest = reviews
  .filter(
    (r) =>
      r.login?.toLowerCase() === OWNER.toLowerCase() &&
      ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state),
  )
  .at(-1);
if (latest?.state === 'APPROVED' && latest.commit_id === head) {
  console.log(`Risk approval: the owner approved ${head}.`);
  for (const r of reasons) console.log(`  ${r}`);
  process.exit(0);
}
console.error(
  `This pull request changes ${RISKS} in ways only the owner decides (PRIN-17):`,
);
for (const r of reasons) console.error(`  ${r}`);
console.error(
  latest?.state === 'APPROVED'
    ? `The owner approved an earlier commit (${latest.commit_id}), not the head (${head}). Ask the owner to approve the pull request again; this check re-runs on the review.`
    : 'Ask the owner to review and approve the pull request on GitHub; this check re-runs on the review. Never approve it yourself.',
);
process.exit(1);
