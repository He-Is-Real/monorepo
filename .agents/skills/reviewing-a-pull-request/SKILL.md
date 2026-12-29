---
name: reviewing-a-pull-request
description: >
  The method for an independent pre-merge review of a pull request in this repository: how to ask for it,
  staying read-only, who can reach what, the passes in order (code before description, stated rules, bugs, history,
  comments, CRAP scores, security and data protection, the description's claims), confidence scores, what is not a finding, and the report shape.
  Use whenever you review a pull request, or brief another agent or tool (for example Gemini) to review one.
  Not for building or fixing the code (building-a-pull-request).
---

# Reviewing a pull request

Contents: Asking for a review · Limits · Who can reach what · Read first · Steps · Tests · Not a finding ·
The report · Check.

A reviewer may block a merge and make suggestions. A finding that would change the database, the API,
behaviour or a risk is labelled "Needs human input" (root `AGENTS.md`, "The owner decides database, API, behaviour
and risk changes").

## Asking for a review

- Ask for "a pre-merge correctness, reliability and data-protection review, following the reviewing-a-pull-request skill".
- When the first reviewer cannot complete a review, Claude Opus 5.6 at medium effort reviews that scope,
  or only the part that was not reviewed.

## Limits

- Stay read-only: no edits, commits, pushes, pull-request comments or cloud changes. Read-only commands
  and the repo's local tests are fine.
- When the review ends, remove any checkout, probe or screenshot folder you made.

## Who can reach what

Anonymous visitors reach the website and the public read API; signed-in people reach the user API;
moderators and admins reach the admin API. Each service signs in to the database with its own
least-privilege login. Nothing on the cluster is reachable from the internet. Pipelines sign in without
stored keys.

## Read first

- The root `AGENTS.md`, `docs/product/principles.md`, `docs/process/working-agreements.md`, and any
  `AGENTS.md` or README in the folders the pull request touches.
- A reviewer without the Claude plugins reads the plugin files directly, read-only: the code-review
  recipe, the security patterns, and the verification-before-completion and test-driven-development
  skills.
- A pull request that changes pages is also checked against the frontend-design skill and the design
  mock-ups (WORK-021).

## Steps

Read every changed file in full, not only the changed lines, and search for callers of changed functions.

1. Read the ticket and the code first, and note what you find before you open the description or the commit
   messages (PRIN-16). `gh pr diff <number>` shows the code. This prints only the ticket line:
   `gh pr view <number> --json body --jq '.body' | grep -iE '^(Closes|Part of|No ticket:)'`.
   Where a review recipe or plugin gives its reviewers the description, leave it out.
2. Check the stated rules, and quote each rule you cite. Include the ticket line: a `No ticket:` reason on a
   change that needs a ticket (root `AGENTS.md`) is a finding. When the ticket is labelled `security`, public text
   that shows how to abuse the hole is a finding: send it to whoever asked for the review, never as a comment.
   A line in `docs/product/behaviour/` that WORK-031 doesn't allow is a blocking finding.
3. Scan for real bugs.
4. Read the history of the changed code.
5. Check comments against the code, and the changed code against the shaping-code skill. Report a shape
   problem under "Design concerns".
6. Open the summary of the pull request's `CRAP report` run (or `crap-report.md` in its `crap-report`
   artifact; a draft has no run: `pnpm crap` in its checkout prints its warnings only) and read "Functions this pull request adds or changes". A warning there (over 30, or over
   the function's own ceiling) is resolved by splitting the function, a test at the right level (root
   `AGENTS.md`, "Tests": never a unit test just for coverage), or raising the function's ceiling with
   a reason in `tools/crap-exceptions.json`. Judge both the reason and the ceiling value (the score
   rounded up, never higher); say so as a finding when either is not sensible, or when a warning is
   left unresolved. A warning alone never blocks a merge. A low score is no proof of a test: report
   changed behaviour that matters (who may see or do what, consent, deletion, limits) and has no test, however
   simple its code. The list includes the worker machines' bash
   scripts ("Bash function …", "Bash script body"): their coverage comes only from the tests listed in
   `TRACED_TESTS` in `tools/scripts/crap-report.mjs`, so a new test of a script counts once it is
   listed there.
7. Run the security and data-protection pass: entry points and where data ends up; data flow; the same
   protection on every sibling path; inputs a checker and its consumer read differently; error paths that
   fall back to "allow"; a check that reads a different field from the action; sensitive data in logs;
   infrastructure grants; pipeline trust; size, count and time limits; cost.
8. Now read the description and the commit messages, and check each claim: the code does it, a test proves it,
   and the owner's words it quotes cover each database, API or behaviour change. A claim the code does not bear
   out is a finding. Drop an earlier finding only when the code, not the description, shows it is not real.
   - On an agent's pull request, compare the line `Bugs found and not fixed:` with what you found and with the rest of
     the description. A bug it leaves out, or one described as an assumption, is a finding.
   - A pull request the owner wrote by hand needs no quote. When another person wrote it by hand, report each
     database, API or behaviour change under "Needs human input", for the owner.
   - When the change comes from outside the team, say in the report that a person must still review it (WORK-032).
9. Before reporting a finding, look for evidence that it is not real, and cite file and line either way.
10. Score each finding 0, 25, 50, 75 or 100. Report those at 50 or more; list 25 to 49 in one line each
    under "Lower confidence".

A claim of passing tests or new behaviour without evidence is a finding.

A finding about a rare edge case goes to the owner as a question, not into a fix round (PRIN-13).

## Tests

- Findings: a test that passes while the real behaviour is broken; a test that depends on timing, load,
  ports or shared state; a new unit test that repeats a behaviour test.
- Never ask for more unit tests. Ask for a test only when an important behaviour has no reliable test at
  the right level.

## Not a finding

- An older fault on lines the pull request did not change, unless the change newly reaches it. It goes under "Older
  bugs seen".
- Anything the linter, type checker or failing tests already catch.
- A nitpick, or general "add more tests, docs or hardening" advice with no concrete effect.
- A behaviour change that is clearly the purpose of the pull request.
- Missing Safari, WebKit, macOS or iOS testing (PRIN-10).
- A person harming only their own browser tab with a file they crafted (PRIN-14).
- Missing migration compatibility before production. A pull request that edits an applied data file
  without raising `dev_database_reset` is a finding (WORK-010).
- A choice the decision records make on purpose. It may be questioned under "Design concerns".

## The report

Most severe first:

1. Summary.
2. Findings: severity, confidence, where, what happens, evidence, smallest fix.
3. Lower confidence.
4. Older bugs seen: each fault that was there before this pull request, with where it is, who meets it and how. They
   don't block the merge. Whoever asked for the review writes their tickets (the triaging-bugs skill).
5. Design concerns.
6. Checked and fine.

With nothing to report, say "No findings" and still list "Checked and fine".

## Check

Every reported finding cites a file and line, and `git worktree list` shows no checkout you made.
