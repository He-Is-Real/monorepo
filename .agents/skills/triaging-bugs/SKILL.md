---
name: triaging-bugs
description: >
  What to do with a bug from the moment it is seen until its ticket closes: telling a bug from a question, an
  assumption or a design concern, searching for it, proving it, writing and rating its ticket, deciding whether
  to fix it now, and closing it. Use whenever you notice something broken while building, reviewing, testing or
  reading logs, when a test fails at random, when the owner or a visitor reports a problem, before you merge a
  pull request or settle a thread that found bugs, and when you list or rank bugs for the owner.
---

# Triaging bugs

Contents: What counts as a bug · Steps · Why it was missed · Closing a ticket · Telling the owner · Examples ·
Check.

A bug you saw is yours until it is fixed or has a ticket number. A pull request's notes, a review and a final
report are not records: nobody reads them after the merge.

Where bugs are written, the EPIC they join and how their questions are asked is in the root `AGENTS.md`.

## What counts as a bug

Ask: would a person lose or see something they should not, or does something differ from a written rule? If yes,
it is a bug, however small, and never an "assumption" or an "accepted limitation".

| Kind           | What it is                                                                                                                                                       | Where it goes                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Bug            | The site or its tools don't do what a behaviour line, a decision, a direction line or a written rule says, or a test or pipeline fails with no fault in the code | A ticket, by the steps below                                  |
| Question       | Nothing approved says what should happen                                                                                                                         | A ticket labelled `needs human input`                         |
| Assumption     | A choice made inside what was approved; nothing is broken                                                                                                        | The pull request, "Assumptions to review"                     |
| Design concern | A shape worth revisiting; nothing behaves wrongly today                                                                                                          | The builder's final report, or the review's "Design concerns" |

## Steps

1. **Search.** Run `pnpm bugs:similar "<what a person sees>"` with two or three different wordings: it compares
   words, not meaning, and covers closed tickets too. If the bug is there, add what you saw to that ticket. Reopen it when it was closed, unless the owner
   accepted the bug. Then go to step 3.
2. **Write the ticket** as soon as you know it is new, before you look into it further. A bug you fix in the pull request you
   are working on needs none. Fill in the bug form,
   `.github/ISSUE_TEMPLATE/bug.md` in the `project` repository, and pass it with `--body-file` and
   `--label bug`. Put what a person sees, in plain words, in the title: the search depends on it. A read-only
   reviewer writes no ticket: the bug goes in the report, and whoever asked for the review writes the ticket.
3. **Prove it.** Write a test that fails on `main` in the way the person saw it, with the same message on
   screen. A test of mocks that only repeats your own guess proves nothing. When a test is not practical, give
   the steps that show it every time.
   - If you can't show it, write "not reproduced yet" in the ticket and the one check that would settle it. Run
     that check before your thread ends, while you still have the details.
   - A test that fails at random is a bug the first time it happens. "Passed on repeat" does not end it. What to
     do with the test itself is in the root `AGENTS.md`, "Tests".
4. **Rate it** by "Scales" in `docs/risks/register.md`, not by feel. Models tend to rate too high. Say who meets
   it, what they do to meet it, and what it costs them.
5. **Add the label `before real stories`** when it could do serious harm, even if that is unlikely: words or data
   lost, private words seen by others, people misled about money, a law broken, or the site down for hours. Only
   the owner takes it off an unfixed bug. The ticket still joins the "Bugs" EPIC.
6. **Decide when it is fixed.** The first line that fits:
   - The fix needs the owner's approval (root `AGENTS.md`, "The owner decides database, API, behaviour and risk
     changes"): label it `needs human input`, with options
     and a recommendation in the ticket. Don't build it. Putting back
     what was already approved needs no new answer.
   - Your pull request brought it in: fix it before the merge.
   - It is small and in code you are already changing: fix it now, in the same pull request.
   - Otherwise leave the ticket open. Bugs labelled `before real stories` are fixed first, then by score.

Only the owner decides to leave something broken. Never close a bug you have shown to be real while it is unfixed, or
call it acceptable, without their answer. "Not reproduced" below is for a bug nobody could show.

## Why it was missed

Do this before you close the ticket of a merged bug that did serious harm or could have (step 5), or whose cause
has turned up before, however small the bug. Do it for any other bug when the owner asks.

1. Search the code once for the same fault elsewhere. Each one you find goes through the steps above.
2. Write two lines on the ticket: why the review and the tests missed it, and which test, check or rule changed.
   Write "none" and the reason when nothing changed.

Write one note for a cause, and link to it from its other tickets. Change a test or an automatic check where one
can catch the cause, and a written rule only where none can.

## Closing a ticket

- **Fixed:** the fix is merged with its test and is live on dev.
- **Not reproduced:** you ran the check from step 3 and it did not show. Say what you tried and close it as "not
  planned", with "not reproduced" in the comment. One that could do serious harm stays open with
  `needs human input`.
- **Not a bug:** name the rule or decision that says so.
- **Accepted by the owner:** as the root `AGENTS.md` says.

Never close a ticket because it is old.

## Telling the owner

- For each bug say who meets it, how, and how bad it is, with its score. List the worst first.
- Say what you could not prove.
- Say a fix is ready to try only when its deployment to dev has finished.

## Examples

These three are invented. Each shows the lines that are hardest to get right.

A bug many people meet, with little harm:

> **Who it affects:** anyone on a phone who opens Themes from the menu, about 1 visit in 5. The first tap closes the menu and nothing opens, so they tap again.
> **How to repeat it:** at 390 px wide, open the menu and tap "Themes" once.
> **Severity:** 3 × probability 7 = 21/100, Medium (per person: about 1 visit in 5, an estimate)
> **Before real stories:** no

A test that failed once:

> **Who it affects:** developers. Nobody using the site. A merge waits about 10 minutes for a second run.
> **How to repeat it:** not reproduced yet. Check: run the test 50 times with `--repeat-each=50` on the tablet screen.
> **Severity:** 1 × probability 4 = 4/100, Trivial (per person: about 1 test run in 200)
> **Before real stories:** no

A suspicion that could do serious harm:

> **Who it affects:** someone who saves a story in two tabs within the same second. The older words may replace the newer ones, and they are not told.
> **How to repeat it:** not reproduced yet. Check: save from two sessions at once against the real database and read back the text.
> **Severity:** 7 × probability 1 = 7/100, Low (per person: two saves in the same second, an estimate)
> **Before real stories:** yes, words could be lost

## Check

Before you merge a pull request or settle a thread, read its description, its reviews and its final report once
more. Every bug in them is fixed or has a ticket. An agent's pull request says so on a line of its own, and CI
fails without it:

- `Bugs found and not fixed: none`
- `Bugs found and not fixed: 231, 240`, the ticket numbers alone. Never write `#` or `He-Is-Real/project#` on this
  line: GitHub reads the words "fixed: He-Is-Real/project#231" as an order to close that ticket.
