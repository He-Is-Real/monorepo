# Risk register

Every risk that still applies, open or decided, and every bug the owner has accepted, one entry each. A bug
nobody has accepted is only in its private ticket, never here. The owner decides what goes in and how each
risk is handled (PRIN-17): a pull request that adds an entry, accepts a risk, or changes or deletes an
accepted entry merges only once the owner has approved it. No check proves that approval: ask the owner, then
quote the owner's exact words and the date in the pull request. Anyone may fix a Links path that moved.
`pnpm docs:check` checks every line below.

Next id: RISK-005 (last added: RISK-004 The database owner login and the backup login are trusted)

## Contents

- Scales
- Fields
- When the owner accepts a bug
- When a risk no longer applies
- Order of the entries
- Markers in the code
- Risks
- Security risks

## Scales

Severity and probability are whole numbers from 1 to 5. Score is severity × probability.

Probability takes one of three readings. Name the one you used in the entry.

- per person: the share of uses in which one person meets the problem. Use it for a bug a person runs into.
- whole part broken: the share of time a part everyone depends on is broken, such as the database.
- one-off event: the chance it happens in the next 12 months, such as a stolen login.

| Number | Per person: share of uses that meet it | Whole part broken: share of time           | One-off event: chance in 12 months | Severity if it happens                                                                                                      |
| ------ | -------------------------------------- | ------------------------------------------ | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1      | Under 0.1% (fewer than 1 in 1,000)     | Under 0.01% (about 4 minutes a month)      | Under 1%                           | Developers only, or a tiny nuisance                                                                                         |
| 2      | 0.1% to 1%                             | 0.01% to 0.1% (4 to 45 minutes a month)    | 1% to 10%                          | A small or rare nuisance for some people                                                                                    |
| 3      | 1% to 10%                              | 0.1% to 1% (45 minutes to 7 hours a month) | 10% to 30%                         | People confused, held up or lose a little; a safeguard is weak                                                              |
| 4      | 10% to 50%                             | 1% to 10% (7 hours to 3 days a month)      | 30% to 70%                         | Work or data lost for some people, one person's private data seen, people misled about money, or the site down for hours    |
| 5      | Over 50%                               | Over 10%                                   | Over 70%                           | Private testimonies seen by others, data lost for good for many, a legal breach (GDPR Article 9), or the site down for days |

Score bands: 1–4 low, 5–9 medium, 10–16 high, 20–25 critical.

## Fields

An entry is a `### RISK-<NNN> <title>` heading followed by these lines, in this order, each as
`- <Field>: <value>`. A new entry takes the `Next id:` above; then raise `Next id:` by one and put the new
entry's id and title in `last added`. Two branches that take the same id then conflict in git: the second one
takes the new `Next id:`. An id is never used twice.
When you rename the newest entry, change its title in `last added` too. When you delete it, leave the
`Next id:` line as it is.

- What could happen: one line under 30 words, "because <cause>, <event>, leading to <effect>".
- Who it affects: which people, and how many.
- Category: security, privacy, data loss, availability, cost, legal or delivery.
- Severity: 1 to 5.
- Probability: `<1-5> (<reading>: <words>)`, for example `2 (per person: about 1 in 300 uploads)`.
- Score: `<severity × probability> (<band>)`, for example `8 (medium)`.
- Treatment: reduce, avoid, share or accept. Reduce and avoid name their ticket in Links.
- How addressed or why left: plain words, with the cost in £ where there is one.
- Decided: the owner's exact words in quotes and the date, or a decision id from
  `docs/decisions/register.md`. Empty only while Status is open. Treatment accept always needs it.
- Review: `indefinite`, a date `YYYY-MM-DD`, or `when project#<number> is done`.
- Links: comma-separated tickets (`project#<number>`), decision ids, rule ids, risk ids and repository paths.
- Status: open (not decided yet), treating (work under way) or accepted. Accepted goes with Treatment
  accept; treating goes with reduce, avoid or share.
- Raised: the date the risk was first written down.
- Last reviewed: the date the owner last looked at it, never before Raised.
- Warning sign (optional): the alert or check that shows the risk starting.

A security entry is public too, so it holds only the title `Security risk, details in project#<number>`,
then Category, Review, Links (with that ticket), Status, Raised and Last reviewed. The private ticket holds
the other fields.

When a review falls due (its date has passed, or a merged pull request closed its ticket), a pull request
that touches the entry or its marked files fails until the owner has reviewed it: set a new Review and
Last reviewed in that pull request. Change Last reviewed only when the owner has reviewed the risk.

## When the owner accepts a bug

1. Add its entry, with Status accepted and its ticket in Links. In that pull request write
   `Part of He-Is-Real/project#<number>`: `Closes` would close the ticket as completed.
2. Once that is merged, close the ticket as "not planned", with a link to the entry:
   `gh issue close <number> -R He-Is-Real/project --reason "not planned" --comment "<link>"`.

A linked ticket that closes as completed means the risk may be gone. A daily job in the project repository
then asks for a review of the entry, in the risk's one review ticket.

## When a risk no longer applies

Delete its entry and every marker for it in one pull request; git keeps the history. Deleting an accepted
entry needs the owner's approval. Deleting another entry needs either a line
`Closes He-Is-Real/project#<number>` in the description, for a ticket the entry links, or the owner's
approval.

A pull request whose description says `Closes He-Is-Real/project#<number>` changes or deletes every entry
that links that ticket.

## Order of the entries

Entries sit under two headings, in this order:

1. `## Risks`: every entry but security ones, highest Score first. Equal scores go in id order, RISK-001
   before RISK-002.
2. `## Security risks`: security entries, in id order. They have no public score, so their place must say
   nothing about it.

When a Score changes, move the entry to its new place in the same pull request.

## Markers in the code

Each repository path in an entry's Links holds a marker for it: a comment `risk: RISK-<NNN>` in that
file's comment syntax, beside the code the risk is about, or a test whose name ends in `(RISK-<NNN>)`.
A directory or a path under `docs/` in Links needs no marker. A marker that names an id with no entry fails
`pnpm docs:check`.

A pull request that changes a file holding a marker says, on a line of its own, `Risk: RISK-<NNN> kept`
when the risk stays as decided, or `Risk: RISK-<NNN> changed` when it changes, with the entry updated to
the owner's newer words, or deleted, in the same pull request.

## Risks

### RISK-001 One database node, in production too

- What could happen: because the database runs on one node, a node failure takes the site down until the node restarts or the database is restored
- Who it affects: every visitor, and everyone with a story or an account
- Category: availability
- Severity: 4
- Probability: 3 (whole part broken: restarts and Spot preemptions leave it down about 0.1% to 1% of the time)
- Score: 12 (high)
- Treatment: accept
- How addressed or why left: a second node would cost more than the £15 a month budget allows; services wait while the database is away, and nightly backups and the restore drill limit what is lost
- Decided: BE-8
- Review: indefinite
- Links: REQ-DIR-025, BE-8, infra/k8s/surrealdb/base/statefulset.yaml
- Status: accepted
- Raised: 2026-11-27
- Last reviewed: 2026-12-26

### RISK-003 A page left open after its account is deleted can still read for five minutes

- What could happen: because a person's database session lasts up to five minutes, a page left open when the account is deleted can still read what is left
- Who it affects: a person whose account is deleted while one of their pages is still open, for example on a shared computer; the page can write nothing
- Category: privacy
- Severity: 3
- Probability: 2 (per person: 0.1% to 1% of account deletions happen with a page still open)
- Score: 6 (medium)
- Treatment: accept
- How addressed or why left: the session ends by itself within five minutes, and every write checks that the account is not deleted
- Decided: BE-7
- Review: indefinite
- Links: REQ-DIR-027, BE-7, libs/database/schema/access-clerk.surql
- Status: accepted
- Raised: 2026-11-27
- Last reviewed: 2026-12-26

### RISK-002 A stolen user-API database login could erase accounts

- What could happen: because the user API's database login may erase any account, someone who stole it could erase accounts, losing their videos and pictures for good
- Who it affects: anyone with an account
- Category: data loss
- Severity: 5
- Probability: 1 (one-off event: under 1% in 12 months; the login's secret lives only in Secret Manager)
- Score: 5 (medium)
- Treatment: accept
- How addressed or why left: Clerk's notice that a sign-in was deleted comes with no session of the person's, so erasure runs as this login; last night's backup restores accounts and written stories, but not the videos, pictures and sign-ins that erasure deletes outside the database
- Decided: RR16
- Review: indefinite
- Links: REQ-DIR-026, BE-7, RR16, libs/database/schema/schema-02-people.surql
- Status: accepted
- Raised: 2026-11-27
- Last reviewed: 2026-12-26

### RISK-004 The database owner login and the backup login are trusted

- What could happen: because the owner login can remove the database's guards and the backup login reads everything, someone who stole either could read or change every record
- Who it affects: everyone with a story or an account, testimonies included
- Category: privacy
- Severity: 5
- Probability: 1 (one-off event: under 1% in 12 months; only the migration Job and the nightly backup Job use them, on private nodes)
- Score: 5 (medium)
- Treatment: accept
- How addressed or why left: a database needs an owner to change its schema, and a backup has to read everything; both passwords come from Secret Manager and neither login is used by a service
- Decided: BE-7
- Review: indefinite
- Links: REQ-DIR-028, BE-7, infra/k8s/surrealdb/base/migrate-job.yaml, infra/k8s/surrealdb/base/backup-cronjob.yaml
- Status: accepted
- Raised: 2026-11-27
- Last reviewed: 2026-12-26

## Security risks

None.
