# Working agreements

Who: every developer and agent working in this repository. The rules in `AGENTS.md` are not repeated here.
Data: none.
Next id: WORK-034

## Branches and worktrees

- **WORK-001** Before more work on a task branch, the branch is rebased onto the latest `origin/main` and pushed with `--force-with-lease`. Main is never merged into a task branch. [PL-MARKS]
- **WORK-002** When a pull request merges, its worktree and local branch are removed in the same step. [PL-MARKS]
- **WORK-003** At the start of a session, `git fetch --prune` runs and every worktree whose pull request is merged or closed and whose tree is clean is removed. [PL-MARKS]
- **WORK-004** Uncommitted work is never deleted: it is kept and listed for the owner. [PL-MARKS]
  Why: it may be the only copy of someone's work.
- **WORK-005** Plan and probe temp folders are deleted right after use. [PL-MARKS]
- **WORK-006** A branch with no remaining purpose is deleted without asking. [PL-MARKS]

## Pull requests

- **WORK-007** Pull requests merge by squash only, so the pull-request title becomes the commit title and is one clear, plain sentence. [PL-MARKS]
- **WORK-008** A pull-request body and a doc footer written by an agent end with `Claude Code <model> <version> (<thinking mode>) on behalf of <developer's name>`, with the other tool's name in place of Claude Code. [PL-Q5]
- **WORK-009** Nobody cuts a review, a test or a step to fit a schedule; unfinished work pauses with clean branches and a note of what is in flight. [PL-MARKS]

- **WORK-031** An agent adds or changes a line in `docs/product/behaviour/` only when a person approved what it says, or to shorten or merge lines without changing their meaning. An agent's assumption stays in the pull request. [PD2]
  Why: a guess written as a rule looks approved to everyone who reads it later.

- **WORK-032** A change by a person outside the `@He-Is-Real/developers` team merges only after a person on the team has reviewed its latest commit. An agent never gives that review, turns on auto-merge for the change, or carries it into another pull request to avoid it. [J-2026-12-26]
  Why: agents use a team member's GitHub account, so an agent's approval there looks like a person's.

## Data before production

- **WORK-010** Before production, a schema change raises `dev_database_reset`, which wipes dev's database and rebuilds it from the schema and seed data (REQ-DIR-011). Nobody writes data-moving scripts or migration-compatibility code. [PL-MARKS]
- **WORK-011** Field and table clean-up is done now, never put off until production. [PL-MARKS]
- **WORK-012** Once real data exists, the wipe rule in WORK-010 ends and every schema change that touches stored data goes to the owner first. [PL-MARKS]
- **WORK-013** Before production, the database moves to the latest official SurrealDB release. [PL-Q3]
- **WORK-014** When SurrealDB releases its fix, the temporary patched build is deleted entirely and the official image is used; the public tracking issue says so first. [PL-MARKS]

## Deploying to dev

- **WORK-015** During development, an agent runs OpenTofu plans locally and is encouraged to apply its branch to dev and test there, not wait on the pipeline. Only production needs a person's approval. [DEV-LOCAL]
- **WORK-028** Dev holds one branch at a time, rebased on main first; when that branch is dropped, main is applied to dev again. [DEV-LOCAL]
- **WORK-016** After a merge, the pipeline's apply on main runs and succeeds, so dev ends exactly as main says. [PL-MARKS]
- **WORK-033** A release starts the servers a few minutes before it updates the database, so a change's servers and pages also work with the database as `main` has it. What is new may be missing until the update; nothing that worked before fails. [RM2]
  Why: the moderation page answered "Internal server error" for 90 seconds when its server called a database function that wasn't there yet.

## Tests

- **WORK-017** Tests run with the same stated parallelism locally and in the pipeline, with zero retries. [PL-MARKS]
- **WORK-018** There are no visual-regression tests; test screenshots are short-lived pipeline files, never committed. [PL-MARKS]
- **WORK-029** A test that proves a behaviour ends its name, or its group's name, with the id of every behaviour it proves, in one pair of brackets: `(REQ-SAV-001, REQ-SAV-004)`. A test that proves none stays while it is useful, and no behaviour is invented for it. [TEST-LINKS]
- **WORK-030** A test's id is its file and full name, unique in the file. A new behaviour line comes with a test naming it, unless planned; `pnpm docs:check --untested <AREA>` lists an area's untested lines. [TEST-LINKS]

## Owner guides and design

- **WORK-019** A guide for the non-technical owner holds only the steps that need the owner's own sign-in: create the account, turn on two-step sign-in, invite the developer as an admin. [PL-MARKS]
- **WORK-020** Owner guides live in Claude Docs and are never committed to the repo. [PL-MARKS]
  Why: they hold account steps for one person, not facts about the code.
- **WORK-021** Design mock-ups live in the private project repo under `context/future/design/`. [PL-MARKS]

## Costs and plans

- **WORK-022** Clerk and Resend stay on their free plans until the site outgrows them; a feature that needs a paid plan is flagged with its cost first. [PL-MARKS]
- **WORK-023** Cost estimates count permanent free allowances and never temporary credits. [PL-MARKS]
- **WORK-024** At the production rollout, dev and production share one Kubernetes cluster in a shared host project, on separate Spot machines; it is not built before then. [PL-MARKS]
- **WORK-025** The admin page that shows media jobs and workers waits for the admin-dashboard EPIC. [PL-MARKS]
- **WORK-026** Worker machines have no TPM chip, so nobody proposes keys bound to one. [PL-MARKS]
- **WORK-027** The setup docs recommend the superpowers, code-review, security-review and frontend-design plugins; where a plugin and this repository's rules disagree, the repository wins. [KS-14]
