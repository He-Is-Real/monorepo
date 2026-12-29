# Risk register

Every risk that still applies, open or decided, and every bug the owner has accepted: one table, one row each,
which scrolls sideways. A bug nobody has accepted is only in its private ticket, never here.

Next id: RISK-018 (last added: RISK-017 Security risk, details in project#341)

## Contents

- Risks
- Who decides
- Columns
- Scales
- A security risk
- When the owner accepts a bug
- When a risk no longer applies
- Markers in the code

## Risks

<!-- prettier-ignore -->
| ID&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Risk&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Score | Severity | Probability&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | What&nbsp;could&nbsp;happen&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Who&nbsp;it&nbsp;affects&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | How&nbsp;addressed&nbsp;or&nbsp;why&nbsp;left&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Treatment | Status | Decided | Category | Review | Last&nbsp;reviewed | Raised&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Links&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; | Warning&nbsp;sign |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| <a id="risk-001"></a>RISK-001 | One database node, in production too | 30/100 (high) | 6 | 5 (whole part broken: restarts and Spot preemptions leave it down about 0.1% to 0.3% of the time, an estimate) | because the database runs on one node, a node failure takes the site down until the node restarts or the database is restored | every visitor, and everyone with a story or an account | a second node would cost more than the £15 a month budget allows; services wait while the database is away, and nightly backups and the restore drill limit what is lost | accept | accepted | BE-8 | availability | indefinite | 2026-12-26 | 2026-11-27 | REQ-DIR-025, BE-8, infra/k8s/surrealdb/base/statefulset.yaml | |
| <a id="risk-002"></a>RISK-002 | A stolen user-API database login could erase accounts | 20/100 (medium) | 10 | 2 (one-off event: one unlikely thing, a stolen login, an estimate; the login's secret lives only in Secret Manager) | because the user API's database login may erase any account, someone who stole it could erase accounts, losing their videos and pictures for good | anyone with an account | Clerk's notice that a sign-in was deleted comes with no session of the person's, so erasure runs as this login; last night's backup restores accounts and written stories, but not the videos, pictures and sign-ins that erasure deletes outside the database | accept | accepted | RR16 | data loss | indefinite | 2026-12-26 | 2026-11-27 | REQ-DIR-026, BE-7, RR16, libs/database/schema/schema-02-people.surql | |
| <a id="risk-004"></a>RISK-004 | The database owner login and the backup login are trusted | 20/100 (medium) | 10 | 2 (one-off event: one unlikely thing, a stolen login, an estimate; only the migration Job and the nightly backup Job use them, on private nodes) | because the owner login can remove the database's guards and the backup login reads everything, someone who stole either could read or change every record | everyone with a story or an account, testimonies included | a database needs an owner to change its schema, and a backup has to read everything; both passwords come from Secret Manager and neither login is used by a service | accept | accepted | BE-7 | privacy | indefinite | 2026-12-26 | 2026-11-27 | REQ-DIR-028, BE-7, infra/k8s/surrealdb/base/migrate-job.yaml, infra/k8s/surrealdb/base/backup-cronjob.yaml | |
| <a id="risk-003"></a>RISK-003 | A page left open after its account is deleted can still read for five minutes | 15/100 (medium) | 5 | 3 (per person: 0.1% to 0.3% of account deletions happen with a page still open, an estimate) | because a person's database session lasts up to five minutes, a page left open when the account is deleted can still read what is left | a person whose account is deleted while one of their pages is still open, for example on a shared computer; the page can write nothing | the session ends by itself within five minutes, and every write checks that the account is not deleted | accept | accepted | BE-7 | privacy | indefinite | 2026-12-26 | 2026-11-27 | REQ-DIR-027, BE-7, libs/database/schema/access-clerk.surql | |
| <a id="risk-014"></a>RISK-014 | Reload drops an unsaved first name | 10/100 (low) | 5 | 2 (per person: 0.01% to 0.1% of drafts, an estimate) | because Reload shows the version saved on another device, a first name not yet saved in this tab is dropped, leading to words lost | someone who changes the same story in two places at once | intended: a change on another device means the person carried on there, so this tab's older copy no longer matters; the title and story text are still kept to copy | accept | accepted | "Option B it is ok to lose this and is intentional behaviour. Record in the risk register.", 2026-12-27 | data loss | indefinite | 2026-12-27 | 2026-12-27 | project#222, REQ-SAV-001, REQ-SAV-006, apps/web/src/components/share/draft-kept.ts | |
| <a id="risk-013"></a>RISK-013 | Story cards move a little as Stories loads | 6/100 (low) | 3 | 2 (per person: 0.01% to 0.1% of visits, an estimate) | because card heights are guessed before they are measured, a card can move as someone presses it, leading to a missed press or the wrong story | people on tablets and computers; nothing moves on a phone with one column | hiding the cards until they are measured would make everyone wait longer; on dev a card on the first screen moves 32 px at most | accept | accepted | "BFX4 C", 2026-12-27 | delivery | indefinite | 2026-12-27 | 2026-12-27 | project#193, apps/web/src/lib/masonry.ts | |
| <a id="risk-016"></a>RISK-016 | A made-up story can lose its picture when dev is reset during a delete | 2/100 (trivial) | 1 | 2 (per person: 0.01% to 0.1% of dev resets, an estimate) | because a delete begun before a dev reset can finish after it, a picture the reset put back is removed, leading to a made-up story without its picture | developers and the owner testing on dev; no real story, since the reset only runs on dev | resetting dev again puts the picture back; closing the gap would change the shared code that also deletes real people's files | accept | accepted | "320 A", 2026-12-28 | delivery | indefinite | 2026-12-28 | 2026-12-28 | project#320, apps/dev-seed/src/app/reset-dev.ts | |
| <a id="risk-005"></a>RISK-005 | Security risk, details in project#272 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-26 | project#272 | |
| <a id="risk-006"></a>RISK-006 | Security risk, details in project#273 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-26 | project#273 | |
| <a id="risk-007"></a>RISK-007 | Security risk, details in project#274 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-26 | project#274 | |
| <a id="risk-008"></a>RISK-008 | Security risk, details in project#275 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-26 | project#275 | |
| <a id="risk-009"></a>RISK-009 | Security risk, details in project#276 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-26 | project#276 | |
| <a id="risk-010"></a>RISK-010 | Security risk, details in project#281 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-27 | project#281 | |
| <a id="risk-011"></a>RISK-011 | Security risk, details in project#282 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-27 | project#282 | |
| <a id="risk-012"></a>RISK-012 | Security risk, details in project#287 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-27 | project#287 | |
| <a id="risk-015"></a>RISK-015 | Security risk, details in project#289 | | | | | | | | accepted | | security | indefinite | 2026-12-27 | 2026-12-27 | project#289 | |
| <a id="risk-017"></a>RISK-017 | Security risk, details in project#341 | | | | | | | | accepted | | security | indefinite | 2026-12-29 | 2026-12-29 | project#341 | |

## Who decides

The owner decides what goes in and how each risk is handled (PRIN-17): a pull request that adds an entry,
accepts a risk, or changes or deletes an accepted entry merges only once the owner has approved it. No check
proves that approval: ask the owner, then quote the owner's exact words and the date in the pull request.
Anyone may fix a Links path that moved. `pnpm docs:check` checks the table.

## Columns

A new risk takes the `Next id:` above; then raise `Next id:` by one and put the new risk's id and name in
`last added`. Two branches that take the same id then conflict in git: the second one takes the new
`Next id:`. An id is never used twice. When you rename the newest risk, change its name in `last added` too.
When you delete it, leave the `Next id:` line as it is.

Rows go highest Score first, equal scores in id order, then security risks in id order. When a Score changes,
move the row in the same pull request. Keep each row on one line, write a bar inside a cell as `\|`, and leave
the header as it is: its `&nbsp;`s keep the columns wide enough to read.

| Column                    | What the cell holds                                                                                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ID                        | `<a id="risk-<nnn>"></a>RISK-<NNN>`: the id, and the anchor that links to its row                                                                               |
| Risk                      | Its name, in a few plain words                                                                                                                                  |
| Score                     | `<severity × probability>/100 (<band>)`, for example `18/100 (medium)`                                                                                          |
| Severity                  | 1 to 10, from the scales below                                                                                                                                  |
| Probability               | `<1-10> (<reading>: <words>)`, for example `4 (per person: about 1 in 200 uploads)`                                                                             |
| What could happen         | One line under 30 words, "because <cause>, <event>, leading to <effect>"                                                                                        |
| Who it affects            | Which people, and how many                                                                                                                                      |
| How addressed or why left | Plain words, with the cost in £ where there is one                                                                                                              |
| Treatment                 | reduce, avoid, share or accept. Reduce and avoid name their ticket in Links                                                                                     |
| Status                    | open (not decided yet), treating (work under way) or accepted. Accepted goes with Treatment accept; treating goes with reduce, avoid or share                   |
| Decided                   | The owner's exact words in quotes and the date, or a decision id from `docs/decisions/register.md`. Empty only while Status is open and Treatment is not accept |
| Category                  | security, privacy, data loss, availability, cost, legal or delivery                                                                                             |
| Review                    | `indefinite`, a date `YYYY-MM-DD`, or `when project#<number> is done`                                                                                           |
| Last reviewed             | The date the owner last looked at it, never before Raised                                                                                                       |
| Raised                    | The date the risk was first written down                                                                                                                        |
| Links                     | Comma-separated tickets (`project#<number>`), decision ids, rule ids, risk ids and repository paths                                                             |
| Warning sign              | The alert or check that shows the risk starting; may be empty                                                                                                   |

When a review falls due (its date has passed, or a merged pull request closed its ticket), a pull request
that touches the row or its marked files fails until the owner has reviewed it: set a new Review and
Last reviewed in that pull request. Change Last reviewed only when the owner has reviewed the risk.

## Scales

Score is severity × probability, both 1 to 10, written out of 100.

| Score  | Band     |
| ------ | -------- |
| 1–5    | trivial  |
| 6–14   | low      |
| 15–29  | medium   |
| 30–59  | high     |
| 60–100 | critical |

When a fault does more than one harm, score each and keep the one with the highest band, then the highest score.

### Severity

Take the highest number that fits in any column. Rate what would happen, not the worst you can imagine. How
rarely it happens belongs in probability.

| Severity | Private data and content                              | Work lost                                               | A person's visit                                            | Site down       | Cost to us | Developers                            |
| -------- | ----------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------- | --------------- | ---------- | ------------------------------------- |
| 10       | More than 10 people's testimonies or accounts exposed | More than 10 people's stories or accounts lost for good |                                                             |                 |            |                                       |
| 9        | 1 to 10 people's testimonies exposed                  |                                                         |                                                             |                 |            |                                       |
| 8        | Other private data exposed                            | 2 to 10 people's stories or files lost for good         |                                                             |                 |            |                                       |
| 7        | Unapproved content shown                              | One person's words or file lost for good                | Told a story is saved, sent or deleted when it isn't        | Over 1 day      | Over £15   |                                       |
| 6        |                                                       | Over 10 minutes to redo                                 | Can't share, watch or sign in that day                      | 1 hour to 1 day |            |                                       |
| 5        | Weak protection, but nothing extra can be reached     | Up to 10 minutes to redo                                |                                                             |                 | Up to £15  |                                       |
| 4        |                                                       |                                                         | Held up over 1 minute, or told something else that is wrong | Under 1 hour    |            |                                       |
| 3        |                                                       |                                                         | Has to press again, reload or find their place              |                 |            |                                       |
| 2        |                                                       |                                                         | Looks untidy                                                |                 |            | Work stops, or a real fault is missed |
| 1        |                                                       |                                                         |                                                             |                 |            | Minutes lost                          |

- Exposed: seen by someone who shouldn't see it, or public against the person's wish.
- A late update or a broken developer tool is 2, unless its ticket names a hole that is open now.
- A broken law counts only when the owner or a lawyer says so. Until then, rate what happens to the person.

### Probability

Pick one reading and name it.

- Per person: the share of uses in which the harm happens, for a fault people run into.
- Whole part broken: the share of time a part everyone depends on is broken, such as the database.
- One-off event: the chance in the next 12 months, or how often. It also covers a fault that has stopped but
  could come back.

Each range includes its lower end and not its upper end.

| Probability | Per person    | Whole part broken | One-off event                                             |
| ----------- | ------------- | ----------------- | --------------------------------------------------------- |
| 1           | Under 0.01%   | Under 0.001%      | Under 0.01%: two unlikely things together                 |
| 2           | 0.01% to 0.1% | 0.001% to 0.01%   | 0.01% to 0.2%: one unlikely thing, such as a stolen login |
| 3           | 0.1% to 0.3%  | 0.01% to 0.03%    | 0.2% to 1%                                                |
| 4           | 0.3% to 1%    | 0.03% to 0.1%     | 1% to 5%                                                  |
| 5           | 1% to 3%      | 0.1% to 0.3%      | 5% to 25%                                                 |
| 6           | 3% to 10%     | 0.3% to 1%        | 25% or more, but less than once a month                   |
| 7           | 10% to 25%    | 1% to 3%          | About once a month, less than once a week                 |
| 8           | 25% to 50%    | 3% to 10%         | About once a week, less than once a day                   |
| 9           | 50% to 90%    | 10% to 30%        | About once a day, less than twice                         |
| 10          | 90% or more   | 30% or more       | Twice a day or more                                       |

- A use is one visit to the page with the fault, one upload, one sign-in, one search or one moderator's
  decision, by anyone. For a developer fault it is one go at the job that goes wrong. Count all uploads, not
  only second uploads.
- Count only uses where the harm happens. Wrong words harm the people who read them and to whom they matter,
  not everyone who opens the page.
- For a whole part, use the last 30 days when measured, and only the time this fault caused. 0.1% of a month is
  43 minutes.
- With no measurement, write "an estimate" and what you counted. When torn between two numbers, take the lower.

## A security risk

Its row is public too, so it holds only the name `Security risk, details in project#<number>`, then
Category, Review, Links (with that ticket), Status, Raised and Last reviewed. Every other cell is empty. The
private ticket holds those, one `- <Column>: <value>` line each, in this order: What could happen, Who it
affects, Severity, Probability, Score, Treatment, How addressed or why left, Decided, Warning sign (optional).

The private ticket "Full risk register (generated, don't edit)" in the project repository shows every row with
those cells filled in. A job writes it from this file and the private tickets: change those, never that ticket.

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
