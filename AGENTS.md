# He Is Real Today monorepo

Nx + pnpm workspace on Node 24 LTS: Next.js (`apps/web`), NestJS on Express (`apps/api-*`,
`apps/workflow`), shared libs (`libs/*`), and SurrealDB Kubernetes manifests
(`infra/k8s/surrealdb`). Read `README.md` first. The table at the end says what to read for each kind of work.

Before starting a task, read `docs/delivery-status.md` (progress) and the behaviour rules for the area you
touch. The rules in this repository override the plan in the `project` repository.

The open work is the tickets in the private `project` repository:
`gh issue list -R He-Is-Real/project --limit 500`.

- An issue labelled `EPIC` is a group of tickets, not a task.
- A ticket labelled `needs refinement` has too little written down: agree its details with the owner before
  starting it.
- The title of a `feature` ticket is published on `docs/delivery-status.md`, unless the ticket also has the
  `security`, `bug`, `qol` or `maintenance` label. Other labels, such as `needs refinement`, don't hide it. Use
  plain words and nothing private; security detail goes in a ticket labelled `security`.
- A ticket labelled `needs human input` waits for a human engineer's or the owner's review or input: its text
  says whose, and for what. Don't start it before that. Write "needs human input", never a person's name.
- A new ticket goes on the private board: `gh issue create -R He-Is-Real/project --project "Ticket Board"`.
  First run `pnpm bugs:similar "<a few words of the title>"`, and add to a close ticket instead of filing a
  repeat.
- A bug's ticket says how bad it is on the scales in `docs/risks/register.md`, in this form:
  `**Severity:** 5 × probability 1 = 5, Medium`. Score an older ticket that says only High, Medium or Low when
  you work on it.
- Every bug joins the "Bugs" EPIC in `project` as a sub-issue, whatever its score. Never put one in a feature
  EPIC, and never reopen a finished feature EPIC for one: `pnpm delivery-status` leaves it out and asks you to
  move it. An EPIC holds 100 tickets; when "Bugs" is full, take out closed ones.
- Fix a bug in a feature that is still being built as part of that work, before its ticket closes.
- A bug is written only in its ticket, never in the public risk register. When the owner accepts one, it gets
  an entry in `docs/risks/register.md`, and its ticket closes as "not planned" with a link to that entry.
- A bug that needs an answer is a ticket labelled `needs human input`, with its options in the ticket. They go on
  a decision page only when it needs a diagram or settles several tickets (`writing-a-decision-doc` skill).
- Planned work, anything visitors or staff would notice, and every security fix need a ticket. Every PR body
  has one of these on a line of its own, and CI fails without it: `Closes He-Is-Real/project#<number>`,
  `Part of He-Is-Real/project#<number>` when more PRs follow, or `No ticket: <reason>`.
- When a PR finishes a ticket, write the `Closes` line in a commit too, run
  `pnpm delivery-status` and commit the page in the same PR. Read any new titles in the diff before you
  commit: someone else may have written them. Run it again after every rebase. Without access to `project`,
  skip that step and say so in the PR.

## The owner decides database, API, behaviour and risk changes

No agent (coding, reviewing or coordinating) decides these on its own:

- Database data structure: tables, fields, types, indexes, record ids, permissions, events and functions
  that change what is stored or who may read or write it, and migrations or data scripts that reshape or
  delete data.
- API: OpenAPI contracts, routes, request and response payloads, status and error codes.
- Behaviour: what users, moderators and admins see and can do, including legal texts, limits and what is
  public.
- Risks: what goes in the risk register and how each risk is handled (PRIN-17).

How it works:

- Build only changes the owner has approved (a decision doc or a direct answer). When an agent
  writes the PR, its body names that approval for each such change. The same PR records the new or changed
  rule in the reference.
- If you need a change the owner has not approved (a new field, a changed route or payload, different
  user-visible behaviour), stop and report it as a question with a recommendation. Do not build it.
- Reviewer agents may block a merge or deployment and make suggestions, but a finding that would change
  any of these levels is labelled "Needs human input" and goes to the owner, not to the coding agent as an
  instruction. An unapproved change at these levels is a blocking finding.
- Exempt: bug fixes that restore approved behaviour, tests, docs, and infrastructure that does not affect
  these levels. The PR needs no line about it.

## Rules everywhere

- A change by someone outside the `@He-Is-Real/developers` team always needs a person's review (WORK-032).
  Until a person on the team has reviewed its latest commit, never merge it or copy it into another pull
  request. Never turn on auto-merge for it. Never approve any pull request on GitHub: you use a person's account.
- Services never call each other. Each API connects to SurrealDB as its own least-privilege user
  (api-public-read is read-only). Do not merge services or share DB users.
- Secrets come only from GCP Secret Manager: through `libs/secrets` (SDK, ADC) in our code, and through
  External Secrets Operator on clusters. Never commit secret values or add key files.
- `.env` files are committed. They hold config only: plain settings, and a secret's Secret Manager _name_
  where code needs one (e.g. `SURREAL_PASSWORD_SECRET=…`), never its value, so every env file is safe to
  publish. gitleaks (pre-commit hook and CI) scans them.
- Commit only source, config, env files and lock files; never build output, caches, test reports,
  OpenTofu state or plans, or logs.
  - A PR that adds a tool or target that writes files adds its `.gitignore` entry in the same PR.
  - If `git status` shows a generated file as untracked, fix `.gitignore`; do not leave it or commit it.
  - When deleting or renaming a project, also delete its old local folder (`dist`, `out-tsc`,
    `node_modules` stay behind as ignored files): `git clean -ndX apps/<old>` to preview, then `-fdX`.
- Nothing on GKE is reachable from the internet: private nodes only, and no `LoadBalancer` or `NodePort`
  Services and no Ingress/Gateway. Workers (Dapr workflow, inference workers) run off Google Cloud and
  connect outbound only, to Pub/Sub. Public entry points are Cloud Run services only.
- Testimonies are GDPR Article 9 data. New personal data must fit the consent and erasure model.
- Every page is mobile-first and works from 320 px phones to 1920 px+ desktops; the rule and its tests
  are in `apps/web/AGENTS.md`.
- Every cloud change goes through OpenTofu (`tools/scripts/tf.sh`), with two named exceptions. Read
  `infra/terraform/AGENTS.md` before any cloud or OpenTofu work.
- CI logs are public (public repo): never print secrets. Workflows start from `permissions: {}`; never
  use `pull_request_target`. Install the secret-scanning hook once per clone:
  `mise trust && mise install && tools/scripts/install-hooks.sh`.
- Read the `writing-logs` skill before adding or changing logging, error handling, request handlers,
  jobs or workers. Its rules are must-follow; ask the owner about anything it does not cover.
- The cloud budget is £15/month with alert emails at £3, £7.50 and £15 (no automatic stop). Never
  unlink billing; storage is always kept.
- State and calculate every cost in pounds sterling (GBP): estimates, comparisons, docs, PRs and
  reports. Write every amount in pounds with `£`, never in pence, however small (`£0.0022`, not
  `0.22p`). When a provider prices in another currency, convert it and name the rate, its source
  and its date once in that text (for example "$1 = £0.7698, xe.com mid-market, 5 December 2026").
- Release selection, for every tool, dependency, base image and action: use stable releases, on an
  LTS release line where the project publishes one. Minor and patch updates within the line in use
  are taken as they come. Moving to a newer LTS line is fine without a further reason. Leave the LTS
  line for a non-LTS release only when something we use is broken and no LTS release fixes it, or
  to fix a qualifying vulnerability that no LTS release fixes. A vulnerability qualifies when it is in
  CISA's Known Exploited Vulnerabilities catalogue
  (https://www.cisa.gov/known-exploited-vulnerabilities-catalog). A vulnerability in VulnCheck's
  known-exploited list (https://www.vulncheck.com/kev) or at an EPSS score
  (https://www.first.org/epss/) of 10% or more also qualifies, unless we can show that our use is not
  affected. Any other CVE is not enough: many reported CVEs are not exploitable in our use. Use a
  release candidate, beta, nightly or other pre-release only when no stable release fixes such a
  break or vulnerability; pre-releases change and break without notice. Every new version waits seven days
  after its release; only a security fix we need skips the wait (CONTRIBUTING.md, "Dependency updates").

## Tests

- Tests check the system's behaviour. A bad test costs more than a failure that a behaviour test catches
  and we fix.
- Test at the highest level that can see the behaviour: Playwright in `apps/web/e2e` across the device
  matrix; the dev behavioural suite (`apps/dev-seed/behavioural`); integration tests against a real
  SurrealDB where the database is the behaviour (permissions, consent, publishing).
- Write a unit test only when something is hard to test from above or the logic is complex enough to need
  its own coverage. Backend changes reach the behaviour tests above them through the Nx `affected` graph.
- Do not test an API route that no finished frontend feature uses yet.
- Tests give the same result locally and in CI: no dependence on timing, machine load, ports or shared
  state.
- Remove a flaky test, or one that stubs away the behaviour it claims to check, or rebuild it at the right
  level. Deleting low-value tests is welcome, without asking first; list each deleted test in the pull request. A flaky test with no clear cause or fix is rewritten one level
  lower (an e2e test becomes a component test of the same behaviour); if still unreliable, delete it
  and list it in the pull request. TDD happens at the behaviour level, where that behaviour is
  defined.
- A test ends its name with the ids of the behaviours it proves, `(REQ-SAV-001, REQ-SAV-004)`; `pnpm docs:check --untested <AREA>`
  lists an area's behaviours with no test (WORK-029, WORK-030). Every CI run keeps the full table as its
  `behaviour-coverage` artifact; open it only when you need the detail.
- Performance and scale tests run only on a developer's machine against a throwaway local SurrealDB in
  Docker: never in CI, GCP or Bunny (budget). They live under `scale/*.scale-spec.ts` with their own
  Vitest config and Nx `scale-test` target (`pnpm nx run api-public-read:scale-test`); do not wire them
  into CI.

## Working in the workspace

Nest 12 packages are ESM only; the services and their libs stay CommonJS TypeScript (no
`"type": "module"`, extensionless relative imports, `__dirname`), bundled by webpack, and Node 24 loads
Nest through `require(esm)`. So a dependency used by a service must not contain top-level `await`
(`ERR_REQUIRE_ASYNC_MODULE`), and service code cannot use `import.meta`. Tests in the Nest apps and libs
use Vitest (`vitest.config.mts`; `vi.fn()`, globals on); the real-SurrealDB suites use
`vitest.integration.config.mts` with libs/database's global setup. `apps/web` uses Jest.

Run tasks through Nx with the package manager prefix (`pnpm nx run-many -t lint test build typecheck`,
`pnpm nx affected -t ...`). Check `pnpm nx <target> --help` rather than guessing flags. Scaffold with the
Nx generators (`pnpm nx g ...`).

## Where to read

| Working on                                 | Read                                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Progress                                   | `docs/delivery-status.md`                                                                                    |
| Behaviour rules                            | `docs/product/behaviour/<area>.md`                                                                           |
| Direction (technical choices for all code) | `docs/system/direction.md`                                                                                   |
| Opinions; how we work                      | `docs/product/principles.md`; `docs/process/working-agreements.md`                                           |
| Building, reviewing or coordinating PRs    | the `building-a-pull-request`, `reviewing-a-pull-request` or `coordinating-work` skill                       |
| A bug you saw or were told about           | the `triaging-bugs` skill                                                                                    |
| Behaviour decisions (every decision id)    | `docs/decisions/register.md`                                                                                 |
| Risks and accepted bugs (every risk id)    | `docs/risks/register.md`                                                                                     |
| Any rule, opinion or term under `docs/`    | the `writing-the-reference` skill; then `pnpm docs:check`                                                    |
| Any text an agent reads                    | the `writing-for-agents` skill (AGENTS.md, skills, briefs, code comments, PR bodies, reports)                |
| Questions for the owner, answers to theirs | the `writing-a-decision-doc` skill                                                                           |
| Logging, errors, handlers, jobs, workers   | the `writing-logs` skill                                                                                     |
| OpenTofu, any cloud change                 | `infra/terraform/AGENTS.md`, then `infra/terraform/README.md`                                                |
| The website and `libs/web-ui`              | `apps/web/AGENTS.md`; `libs/web-ui/README.md`                                                                |
| Database schema, queries, SurrealDB traps  | `libs/database/SURREALDB-NOTES.md`; `docs/db-permissions.md`                                                 |
| API contracts                              | `libs/contracts/README.md` (specs are the source of truth, changed with the code); `docs/api-conventions.md` |
| Tests                                      | "Tests" above; the device matrix in `apps/web/e2e/devices.ts`                                                |
| CLIs, accounts, local set-up               | `docs/tooling-and-accounts.md`                                                                               |
| Reading logs                               | `docs/runbooks/logs.md`                                                                                      |
| Dashboards, charts, stats pages            | the `building-dashboards` skill                                                                              |
| Security alerts, vulnerabilities, CVEs     | the `triaging-vulnerabilities` skill                                                                         |
| Code shape: files, modules, queries        | the `shaping-code` skill                                                                                     |
| Media worker, Bunny, media ready           | `docs/runbooks/media.md`                                                                                     |
| Transcripts: rules, fillers, paragraphs    | `docs/product/behaviour/transcripts.md`; a media-worker test fails when it and the code differ               |
| Database restore and restore drill         | `docs/runbooks/restore.md`                                                                                   |
| Worker machines, their OS image            | `docs/runbooks/worker-os.md`                                                                                 |
| Manual tests before a release              | `docs/runbooks/manual-release-tests.md`                                                                      |

In a new clone run `mise trust` once; if `pnpm docs:check` cannot run, `node tools/scripts/docs-check.mjs` gives the same check.

Skills live in `.agents/skills/<name>/SKILL.md`.
