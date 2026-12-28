---
name: building-a-pull-request
description: >
  How a builder agent turns a task brief into a finished pull request in this repository: what to read,
  which skills to use in what order, local checks, filling in the pull-request template, waiting for the
  pipeline and the final report. Use whenever
  you are asked to build, fix or change code, docs or infrastructure and open a pull request. Not for
  reviewing someone else's pull request (reviewing-a-pull-request) or coordinating several builders
  (coordinating-work).
---

# Building a pull request

The rule that the owner decides database, API, behaviour and risk changes is in the root `AGENTS.md`, "The owner
decides database, API, behaviour and risk changes". Follow it; this skill does not repeat it. Opinions are in
`docs/product/principles.md` and working agreements in `docs/process/working-agreements.md`.

## Steps

1. Read `AGENTS.md`, `README.md`, `docs/delivery-status.md`, `docs/api-conventions.md`,
   `docs/db-permissions.md`, and any `AGENTS.md` or README in the folders you touch.
2. Work in your own worktree, on a branch off `origin/main`. Never change the machine-wide git settings.
3. Use these skills in order: brainstorming (short, on your own: record assumptions instead of asking),
   writing-plans, test-driven-development at the behaviour level, systematic-debugging when something
   fails, verification-before-completion before any claim that it works. Shape the design and the plan
   with the shaping-code skill.
4. Build the change and its tests. A bug fix starts with a test that fails on `main`. Take every bug you see on the way
   through the triaging-bugs skill.
5. Before pushing, run locally what the pipeline runs for the affected projects:
   `pnpm nx affected -t lint typecheck test build`, plus any end-to-end or integration suite the change
   reaches.
6. Commit, then run `pnpm crap`: it runs only the tests that could change a changed function's CRAP score,
   often none. Resolve each warning (over 30, or over the function's own ceiling) by splitting the function,
   a test at the right level ("Tests" in the root `AGENTS.md`: never a unit test just for coverage), or
   raising its ceiling in `tools/crap-exceptions.json` to its score rounded up, with a reason. A warning alone
   never blocks a merge. No warning does not mean no test is needed: a simple function that decides something
   that matters (who may see or do what, consent, deletion, limits) still needs its behaviour tested, at the
   level "Tests" gives. A bash function's test counts only when it runs the script as `bash <script>` and is
   listed in `TRACED_TESTS` in `tools/scripts/crap-report.mjs`. Then push. Each commit message ends with the
   `Co-Authored-By:` line of the model that wrote it.
7. Open the pull request as a draft (`gh pr create --draft`, body below).
8. When the pull request touches keys, sign-in, access roles, Bunny settings or workflows, run
   security-review on your own changes. It reads the pushed branch, so commit and push first.
9. Wait for the pipeline and fix failures until it is green. Then mark the pull request ready (`gh pr ready`):
   that starts GitHub's full `CRAP report`, which drafts skip. Resolve anything new in its summary as in step 6.
10. Remove every temp folder and extra worktree you made, and every container image that only your check added:
    `docker run --rm` removes the container but keeps its image. List `docker images` (or `podman images`) before
    the check, so you know which are yours. Keep an image that was there before, that the repository names or
    that another session uses. Remove the others by name using `docker image rm --no-prune` or
    `podman rmi --no-prune`, without `--force`.
11. Send the final report (below).

When a skill returns, carry on with the remaining steps. A skill's output is not the final report.

## Limits

- Never run code-review or simplify on your own work. A separate reviewer does.
- A builder never merges, never approves an environment gate and never applies. A local plan is fine.
- A cheap, obvious assumption may be made and listed. For an expensive one, stop and ask.
- When a wrong guess would cost real rework, stop and report a question instead of guessing.
- Stop only processes you started, by process id. Never stop processes by name: another session's
  server may share the name. When a port is taken, pick a free one.

## A ticket labelled `security`

The branch name, commits, pull request, its comments and the pipeline's logs are public before the fix is live.

- All of them say what the site now does, plus the ticket number: "Captions load only for people who may see the
  story", not "Anyone can read captions".
- How to abuse the hole, who found it and how bad it is stay in the ticket.
- Name tests by the right behaviour, not by the attack.
- Once the real site is open, a High or Critical one that a stranger could use is fixed in GitHub's private copy (a draft
  security advisory's temporary private fork). No pipeline runs there: run its checks yourself.

## The pull-request body

- Copy `.github/pull_request_template.md` to a temp file, fill it in and pass it with `--body-file`. The
  template is the only list of what everyone writes. `gh pr create` does not show it when you pass a body.
- An agent adds three things to it: under "What changed", the owner's approval of each database, API,
  behaviour or risk change (the decision id and their words; nothing when there is no such change); the line
  `Bugs found and not fixed: none`, or the ticket numbers alone in place of `none` (the triaging-bugs skill, "Check"); and
  the WORK-008 label as the last line.
- Aim for a few sentences on a small change and at most 400 words on a large one. The detail is in the code,
  the tests and the ticket.
- Say how things are now, not how the work went: no review rounds. After your last push, correct every line
  that is no longer true.
- An assumption never becomes a behaviour line (WORK-031). Something that doesn't work is a bug with a ticket, not an
  assumption.
- Architecture worth revisiting while it is cheap goes in the final report, not here. When it needs a choice
  before the merge, it goes under "Needs human input".

## The final report

The pull-request number and link, branch, head commit, pipeline state, a summary, the test evidence, the
assumptions and design concerns, each bug you found with its ticket number, and anything left undone.

## Check

`gh pr checks <number>` shows every check passed, `git worktree list` shows no worktree of yours
except the pull request's own, and the image list of each engine you used shows no image that step 10 says to remove.
