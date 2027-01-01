# He Is Real Today — monorepo

Platform monorepo for [heisreal.today](https://www.heisreal.today/): an Nx workspace holding the
Next.js site, the NestJS services and the SurrealDB Kubernetes configuration.

Decisions are listed in [docs/decisions/register.md](docs/decisions/register.md); each row names its
decision page. The private `project` repository holds the tickets. Its planning files are frozen history: they still hold architecture background
(`context/future/architecture/`, notably `service-topology.md`, `stack-decisions.md` and `gdpr-consent.md`),
and this repo's `docs/` win wherever the two disagree. Progress is in [docs/delivery-status.md](docs/delivery-status.md); the rules for how the site behaves are in [docs/product/behaviour/](docs/product/behaviour), one file per area, and
the short engineering direction (what we build with today) in [docs/system/direction.md](docs/system/direction.md).
The API contracts are in [`libs/contracts`](libs/contracts), and the rules they follow (CQRS-lite,
commands vs CRUD, errors, versioning, concurrency, "agree first") in
[docs/api-conventions.md](docs/api-conventions.md).

## Layout

| Path                   | What                                                | Notes                                                                             |
| ---------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `apps/web`             | Next.js (App Router) site                           | Tailwind v4 + shadcn/ui; reads api-public-read only                               |
| `apps/api-public-read` | Anonymous public read API (NestJS/Express)          | DB login `service:api_public_read`, read-only                                     |
| `apps/api-user`        | The signed-in person's reads and commands           | DB login `service:api_user`; personal work runs as the person                     |
| `apps/api-admin`       | Moderation/admin API (restricted hostname)          | DB login `service:api_admin`                                                      |
| `apps/housekeeping`    | Cloud Run Job: clean-ups, media resend              | DB login `service:housekeeping`; [README](apps/housekeeping/README.md)            |
| `apps/workflow`        | Media result writer and AI check ratings, Cloud Run | Only the media worker and Pub/Sub's push may call it; DB login `service:workflow` |
| `apps/media-worker`    | Media worker with Dapr, on the Raspberry Pi         | No database; acts as `media-worker` ([runbook](docs/runbooks/media.md))           |
| `apps/dev-seed`        | Dev-only Job: resets dev to dummy data              | System user `dev_seed` (dev only); [README](apps/dev-seed/README.md)              |
| `libs/secrets`         | Reads GCP Secret Manager via the SDK                | Fetched once at startup; missing secret = clear failure                           |
| `libs/database`        | SurrealDB client (surrealdb.js), schema             | Own login per service; startup fails after 15 s if DB is down                     |
| `libs/story-cards`     | Public story cards and media link signing           | Shared by api-public-read and api-user                                            |
| `libs/rating-queue`    | Sends the AI check's rating jobs, and its switch    | Used by api-user, api-admin and workflow; `AI_CHECK` (default `off`)              |
| `libs/health`          | `GET /health` → `{ status, service, db }`           | 503 when the DB is down; `/testing` boots an app in tests                         |
| `libs/auth`            | Clerk sign-in for api-user and api-admin            | Networkless JWT check, `user` row on first use, role guard; `/testing`            |
| `libs/http`            | CORS allowlist and RFC 9457 problem responses       | `CORS_ALLOWED_ORIGINS`; `ProblemFilter`                                           |
| `libs/policy-watch`    | Playwright `test` failing on policy refusals        | Web e2e and the dev behaviour suite: pages, frames, workers                       |
| `libs/roles`           | The role set and role decorators                    | `@RequiresRole` / `@NoRoleRequired` on every api-user/api-admin route             |
| `libs/logging`         | The shared JSON log format (one line per entry)     | `severity`, `message`, `timestamp`; `LOG_LEVEL` (default INFO); `/nest`           |
| `libs/contracts`       | OpenAPI 3.1 specs, the API source of truth          | `pnpm nx run contracts:lint-openapi`; [README](libs/contracts/README.md)          |
| `infra/k8s/surrealdb`  | SurrealDB on Kubernetes (Kustomize)                 | [README](infra/k8s/surrealdb/README.md)                                           |
| `infra/terraform`      | All cloud infrastructure (GCP, GKE, Cloud Run)      | [README](infra/terraform/README.md)                                               |
| `infra/clerk`          | Clerk instance settings as code (Clerk CLI)         | [README](infra/clerk/README.md); the non-OpenTofu cloud config                    |
| `tools/docker`         | Dockerfiles: NestJS services, Next.js site          | `pnpm nx run <service>:container` (also `web`)                                    |

Services never call each other; each API only talks to SurrealDB (and, later, queues).

**Background work (Dapr off Google Cloud).** The Dapr workers run off Google Cloud, on
our Raspberry Pi and later in the church, never on GKE. They pull work from Pub/Sub and connect
outbound only, so they can't reach the database. They call the Cloud Run result writer,
`apps/workflow`, directly with their answers (only the worker's Google account may), and it writes
them to SurrealDB; every job is written to the `mediaJob` table before it is queued. The first
worker, the media worker (its own app, `apps/media-worker`), comes with the next media-ready PR
([docs/runbooks/media.md](docs/runbooks/media.md), "Media ready").

## Getting started

Every CLI and account you need, and a new-developer checklist, are in
[docs/tooling-and-accounts.md](docs/tooling-and-accounts.md).

Needs **Node.js 24 LTS** (`.nvmrc`), **pnpm 12** (`packageManager`), and **gcloud** logged in with
`gcloud auth application-default login` (plus `gcloud auth login`, same account, for the local
`images` OpenTofu root). `kubectl` and kubeconform (`mise install`, pinned in
`mise.toml`) only for the database manifests.

```bash
pnpm install
pnpm nx dev web                   # http://localhost:3000
cp apps/api-public-read/.env.example apps/api-public-read/.env   # GCP_PROJECT=heisreal-dev
pnpm nx serve api-public-read            # http://localhost:3001/health (needs a local SurrealDB)

pnpm nx run-many -t lint test build typecheck   # everything
pnpm nx affected -t lint test build typecheck   # only what your branch changed
pnpm nx validate surrealdb-k8s                   # render the Kubernetes manifests
pnpm nx run database:test-integration            # schema + permission tests on SurrealDB (needs Docker)
pnpm nx run auth:test-integration                # Clerk sign-in → person session on SurrealDB (needs Docker)
pnpm nx run api-public-read:test-integration     # the public read API over the dev dataset on SurrealDB (needs Docker)
pnpm nx run api-user:test-integration            # api-user's account bootstrap on SurrealDB (needs Docker)
pnpm nx run workflow:test-integration            # the media result writer on SurrealDB (needs Docker)
pnpm exec playwright install chromium && pnpm nx e2e web   # responsive device matrix, light + dark
# Ports 4300–4303 (web: dev, Go live, API down, signed in) and 4310–4313 (stub APIs); if one
# is busy, move them all: E2E_PORT_BASE=4400 pnpm nx e2e web. No internet needed: the real
# Clerk is checked on dev (dev-seed:behavioural).
pnpm nx run terraform:test                        # `tofu test` of every OpenTofu module (offline, mock providers)
```

## Secrets

**Google Cloud Secret Manager is the only place secrets live** — not git, `.env` files, CI
settings or OpenTofu state. Config holds only a secret's _name_ (e.g.
`SURREAL_PASSWORD_SECRET=surreal-api-public-read-password`). Authentication is keyless everywhere
(Application Default Credentials: your gcloud login, the Cloud Run service account, Workload
Identity on GKE and in GitHub Actions); never create key files. Programs we don't write (SurrealDB
and its Jobs) get secrets from External Secrets Operator, or `local-secrets.mjs` on local developer machines.

## Cloud and CI

All cloud changes go through OpenTofu (run with `tools/scripts/tf.sh`); see [infra/terraform/README.md](infra/terraform/README.md).
Dev runs in GCP project `heisreal-dev` (London): `api-public-read` and `web` (public since 0.9) and
`api-user` and `api-admin` (since M2's start; a Clerk token on every route but `/health`) on Cloud
Run (scale to zero, max 2 instances each; https://web-jbxp6odnsa-nw.a.run.app, not indexed) and SurrealDB on
GKE Autopilot Spot Pods, about £3–5/month.

- **`ci.yml`** (every PR, the required check): format check, then `lint test build typecheck validate`
  (`test` includes `terraform:test`, the OpenTofu modules' `tofu test`), `test-integration`
  (`libs/database`, `libs/auth`, `api-public-read` and `api-user` against a SurrealDB container, see
  [docs/db-permissions.md](docs/db-permissions.md)) and container builds for affected projects (`validate`
  includes kubeconform on the Kubernetes manifests). Beside those, when web is affected, the
  Playwright device matrix runs in 6 parallel shards from one build of the site (each shard runs like
  a local `web:e2e`: 4 workers, no retries; `apps/web/e2e/shard-balance.ts` deals the tests out
  round-robin so every shard gets an even share of every device). Every page's "fits the screen" checks (no
  sideways scroll, 44 px targets, readable layout) run on all devices; whole flows and other behaviour run
  on the two `BEHAVIOUR_DEVICES` (`apps/web/e2e/devices.ts`). Screenshots land in one `web-e2e-screenshots` artifact,
  and a failure adds one merged `web-e2e-report` (HTML, with traces). The required check is the
  `main` job, which passes only when all of these do. The Nx cache, the pnpm store, Playwright's
  browser and Chromium's system packages (`tools/scripts/playwright-deps.sh`) are kept between runs in
  the Actions cache. Both api-public-read's integration tests and web's e2e stub are checked against
  `libs/contracts/openapi/api-public-read.yaml`, and api-user's integration tests and the stub's api-user half against
  `api-user.yaml`, so the stubs can't drift from the APIs.
- **`crap-report.yml`** (every PR that is not a draft, push to `main`, and by hand on any branch, its own workflow): scores every function in the services (apps but web, libs but web-ui) by CRAP from unit and integration coverage (`tools/scripts/crap-report.mjs`) into the run summary and a 90-day `crap-report` artifact. A report, not a gate: neither CI nor the deploy waits for it. `pnpm crap` gives a branch's own warnings locally, running only the tests that could change them; the pre-push hook runs it on pushes to a PR that is not a draft.
- **`codeql.yml`** (every PR, push to `main` and weekly, its own workflow): GitHub CodeQL code scanning of the JavaScript/TypeScript, the Python and the workflows themselves (`actions`), from the sources with no build, default query suite (`.github/codeql/codeql-config.yml` skips build output and test fixtures). Alerts land under Security > Code scanning. Never a deploy gate: neither CI's required check nor `tofu-apply.yml` waits for it.
- **`security-scan.yml`** (pull requests that touch what it reads, push to `main` and weekly, its own workflow): Trivy on the system packages of our images and on the OpenTofu, Kubernetes and Docker files, zizmor on the workflows. Findings land beside CodeQL's and never fail it; a scan that could not finish does. Never a deploy gate.
- **`cloud-posture.yml`** (weekly, or by hand on `main`): Prowler reads the settings of the dev Google Cloud project with an identity that can only read. Findings go to a private bucket and never fail it; a setting it could not read does (`infra/terraform/README.md`).
- **`images.yml`** ("Release Images", every push to `main`; it skips the build when no service
  changed) and **`snapshot-images.yml`** (manual, any branch): build the services whose code
  changed, side by side in one job, and push them to `apps` / `apps-scratch`. Which build each
  environment runs is committed in `infra/terraform/live/<env>/gcp/images.auto.tfvars`.
- **`tofu-plan.yml`**: automatic, read-only OpenTofu plans of the roots a PR touches (never bunny).
- **`tofu-apply.yml`**: the only CI path that changes the cloud. One run per merge, started when
  Release Images finishes; it plans every root unattended, waits for the merge's CI on `main` to pass, then applies
  exactly the saved plan, with no approval stop (dev only; production applies will need one). Dispatch it to recover from anything. After a
  successful apply it dispatches **`dev-behavioural-tests.yml`** (reset dev, then test the real site,
  API and Bunny together).
- **`tofu-drift.yml`**: weekly full-refresh plans; fails on drift.
- **`reset-dev-data.yml`** and **`dev-behavioural-tests.yml`** (manual, `main`): reset dev to
  the dummy dataset with the `dev-seed` Job, then (tests) check the dev URLs against it
  ([apps/dev-seed](apps/dev-seed/README.md)).
