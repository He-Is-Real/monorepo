# OpenTofu

**Every cloud change goes through OpenTofu, including proofs of concept** (OpenTofu 1.13.13,
never Terraform; the directory keeps its name). No console clicks or ad-hoc `gcloud … create`.
Anything created by hand gets adopted with an `import` block. Read-only `gcloud`/`kubectl`
commands are fine. Exceptions: the Clerk instance's settings (`infra/clerk`) and
[recovering a KMS key version](#break-glass-recover-a-kms-key-version).

Background and decisions (project docs, `context/research/`): `terraform-state-options.html`,
`gke-pods-and-costs.html` (Autopilot + Spot, no load balancer), `db-scaling-and-safe-stops.html`,
`m1-dev-data-decisions.html` and `opentofu-access-model-decision.html` (C).

## Layout

```
modules/
  bootstrap/   project, APIs, state bucket, KMS keys, CI identities (keyless), budget, Bunny account key secret, log bucket (London) and its filter for search addresses, the audit log of reads, the posture scan's identity and results bucket
  org/         organisation-wide UK settings and the roles to set them (live/org only; its README)
  gcp/         network, Artifact Registry, GKE Autopilot, secrets, backups, Cloud Run, dev-seed Job (dev), media ready's Pub/Sub
  cluster/     inside GKE: External Secrets Operator, SurrealDB (Kustomize overlay), migrations
  db-migration/ the migration bundle and Job name (no providers; `tofu test` offline)
  db-identity/ SurrealDB's identity config: init Secret names, restart hash, marker (same)
  bunny/       Bunny.net: Stream library, storage zone + pull zone, app keys in Secret Manager
  bunny-state-guard/ the bunny root's "never public" check (no providers; tested)
  stripe/      donations in Stripe: product, prices, Payment Links, donor portal (tested, mock provider)
  cloudflare/  the worker shell's tunnels, their tokens in Secret Manager, the Cloudflare One Client's settings (tested, mock providers)
live/dev/      one root per concern, applied in this order:
  bootstrap/   developer only, locally (billing roles)                  state: dev/bootstrap
  gcp/         tofu-apply.yml after merge, or a developer            state: dev/gcp
  images/      a developer (Docker), or tofu-apply.yml on request    state: dev/images
  cluster/     tofu-apply.yml after merge, or a developer            state: dev/cluster
  bunny/       tofu-apply.yml after merge (as tf-bunny), or a developer state: dev/bunny (private)
  stripe/      tofu-apply.yml after merge, or a developer, Stripe sandbox state: dev/stripe
  axiom/       tofu-apply.yml after merge, or a developer, the logs dataset state: dev/axiom
  cloudflare/  tofu-apply.yml after merge (after gcp), or a developer     state: dev/cloudflare
  openrouter/  tofu-apply.yml after merge, or a developer, the AI check's route to Jev state: dev/openrouter (private)
live/org/      the organisation's settings (every project): an org admin, locally   state: org
```

State is in `gs://heisreal-dev-tfstate` (London, versioned, 30 days of old versions, 7 days of
soft delete, locked), encrypted with Cloud KMS ([Encryption](#encryption)). Roots read each
other's outputs through `terraform_remote_state`. **State holds no secrets:** passwords are
write-only and Google tokens are `ephemeral`, so keep it that way when adding resources. The two
approved exceptions are `bunny` ([below](#bunnynet)), which only developers and `tf-bunny` can read or
decrypt, and `openrouter` ([below](#openrouter-the-ai-check)), which only developers and `tf-deployer` can
read. Nothing reads either state through `terraform_remote_state`.

## Day to day

Log in with `gcloud auth login --update-adc` (your Workspace forces re-authentication now and
then) and `mise install` (OpenTofu at the `mise.toml` pin; `tf.sh` refuses any other version). Then run every root
through **`tools/scripts/tf.sh <root> <tofu args>`**:

| Command                                                                 | Does                                                                                                              |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `tf.sh <root> init` / `plan` / `apply`                                  | `tofu -chdir=infra/terraform/live/dev/<root> …`; every `plan` also runs the UK location check (below)             |
| `tf.sh <root> plan-summary <planfile>`                                  | changed addresses, actions and a count only (what CI publishes; safe for bunny)                                   |
| `tf.sh <root> location-check <planfile>`                                | reports anything the plan puts outside the UK; warns in dev, fails elsewhere ("Where data lives"; safe for bunny) |
| `tf.sh bunny-cli <args>`                                                | the bunny CLI with the account key from Secret Manager, for that one process                                      |
| `tf.sh bunny-mask secrets\|state`                                       | CI only: `::add-mask::` every Bunny key before tofu runs                                                          |
| `tf.sh stripe-mask`, `axiom-mask`, `cloudflare-mask`, `openrouter-mask` | CI only: `::add-mask::` the key that root's provider runs with, before tofu runs                                  |

**Identity.** Locally `tf.sh` acts as the root's CI identity, so a local plan sees what CI sees:
gcp, images, cluster, stripe, axiom, cloudflare and openrouter as `tf-deployer`, bunny as `tf-bunny` (developers hold Token Creator on
both), bootstrap always as you. `TF_SH_IDENTITY=self` uses your own credentials; an email picks
another account. In GitHub Actions it uses the job's ambient credentials.

**Refusals.** `TF_LOG*` and GitHub step debug (`RUNNER_DEBUG=1`): debug logs print API responses,
Bunny keys and secret payloads. `TF_ENCRYPTION` is always unset (it would replace the encryption
config in code). For bunny: `state pull`, `show -json` and `output -json`, which print the keys.

| Task                        | Command                                                                                                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Stop / start SurrealDB      | `tf.sh cluster apply -var surrealdb_replicas=0` (or `1`); the disk is kept                                       |
| Back up SurrealDB now       | `tf.sh cluster apply -var backup_run=<new id>`; a later plain apply removes the Job                              |
| Migrate the schema          | apply `cluster`, check the Job, then deploy (SurrealDB README, "Schema migrations")                              |
| Replace a Cloud Run service | apply `gcp` with `-var run_deletion_protection=false`, then again with that and `-replace=<address>`, then plain |
| Plan with your own rights   | `TF_SH_IDENTITY=self tools/scripts/tf.sh <root> plan`                                                            |

Read the plan before a local apply. After a local apply
from a branch, the next `tofu-apply.yml` run moves dev back to what `main` says.

## Images

Which build each service runs is committed in `live/<env>/gcp/images.auto.tfvars`, so every apply
converges on git and git history is the deploy log. Decision doc:
`context/research/image-selection-options.html`.

| Value in dev   | Means                                                                                 |
| -------------- | ------------------------------------------------------------------------------------- |
| `"main"`       | newest CI build from `main` (repo `apps`; only `images.yml` on `main` can push there) |
| `"snapshot"`   | newest development build (repo `apps-scratch`; unmerged code; never allowed in prod)  |
| `"…@sha256:…"` | hold the service on exact build                                                       |

| Task                        | How                                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| Deploy the latest `main`    | nothing: the `tofu-apply.yml` run Release Images triggers plans the new digest and applies it         |
| Build a snapshot locally    | `pnpm nx run-many -t prune -p $(tools/scripts/image-services.sh)`, then `tf.sh images apply` (Docker) |
| Build a snapshot in CI      | Actions → "Snapshot images" → Run workflow on your branch                                             |
| Run a snapshot in dev, once | apply `gcp` locally with `-var 'image_overrides={"api-public-read"="snapshot"}'`                      |
| Keep dev on snapshots       | set the service to `"snapshot"` in `images.auto.tfvars` on your branch, apply `gcp` locally           |
| Roll back                   | revert the change to `images.auto.tfvars` (or pin the previous digest), then apply                    |

An apply from `main` always moves dev back to what `main` says; read the plan. `apps` tags
are immutable. `apps-scratch` keeps the 15 newest builds per service and deletes older ones after
14 days, so don't pin dev to an old snapshot for long.

## CI

| Workflow                    | When                                                       | Identity                                                                                                                                 | Changes the cloud?                               |
| --------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `tofu-plan.yml`             | automatically on PRs touching infra                        | `tf-planner` (gcp, images; read-only); `tf-cluster-planner` (cluster, `cluster-plan` env)                                                | Dry-run writes in `database`                     |
| `tofu-apply.yml`            | every Release Images run (one per merge), dispatch         | `tf-deployer` (gcp, cluster, images, stripe, axiom, openrouter, cloudflare), `tf-bunny` (bunny): only this workflow and drift, on `main` | Yes, dev only, no approval stop                  |
| `tofu-drift.yml`            | weekly (Monday 06:17 UTC) and dispatch                     | `tf-deployer` (gcp, cluster, stripe, axiom, openrouter, cloudflare), `tf-planner` (bootstrap), `tf-bunny` (bunny)                        | No                                               |
| `images.yml`                | every push to `main` ("Release Images"; builds if changed) | `ci-image-pusher`: only `main` pushes                                                                                                    | Pushes to `apps`                                 |
| `snapshot-images.yml`       | **manual** Run workflow, any branch                        | `ci-snapshot-pusher`: only that workflow                                                                                                 | Pushes to `apps-scratch`                         |
| `reset-dev-data.yml`        | **manual** Run workflow, `main`                            | `ci-dev-seeder`: only this and `dev-behavioural-tests.yml`, dispatched on `main`                                                         | Starts the dev-seed Job (made-up data, no apply) |
| `dev-behavioural-tests.yml` | **manual** Run workflow, `main`                            | `ci-dev-seeder` for the reset job; `ci-dev-tester` for the test job: only this workflow, dispatched on `main`                            | Resets dev data, then tests the dev URLs         |
| `cloud-posture.yml`         | weekly (Monday 05:43 UTC) and Run workflow, `main`         | `ci-posture-scan`: only this workflow, on `main` ([Posture scan](#posture-scan))                                                         | No: adds results to `heisreal-dev-posture`       |

All keyless (Workload Identity Federation, limited to this repository's ID; forks get nothing).
The repository is public, so **Actions logs, summaries and artifacts are world-readable**
([Bunny.net](#bunnynet) for how its jobs handle that).

**`tofu-plan.yml` (PRs, advice only).** Offline checks first, failing the run on any error:
`tofu fmt`, `validate` of every root, the encryption key names and enforcement, the Bunny key
attributes being sensitive, every Kustomize overlay rendered and checked with kubeconform, and the
planner's dry-run-only policy on kind. `ci.yml`'s required job runs the modules' `tofu test`
(`terraform:test`, `infra/terraform/test-modules.sh`; locally `pnpm nx run terraform:test`) and the
database integration suite, so those block merges. Then the roots the PR
touches (`tools/scripts/tf-roots.sh`) are planned with `-refresh=false -lock=false` (the planners
can't take the lock or read secret values). **bunny, stripe, axiom, openrouter and cloudflare are never planned on a PR** (tf-bunny is
available only on `main`; tf-planner can't read the Stripe key, the Axiom token, the OpenRouter management key or the Cloudflare token); bootstrap is planned and applied locally.

**Approve the cluster plan straight away.** A PR that touches the cluster root waits at the
`cluster-plan` gate until someone approves it (the approval only lets the planner send dry runs;
nothing changes). Builders, and Claude for Joel, approve it as soon as the PR is open instead of
when the review starts: it used to wait 10 minutes or more on a quarter of infra PRs (pipeline
speed review).

**Approvals (Joel, 2026-11-27).** Plans run on their own; dev applies run on their own after merge;
an apply to production needs one manual approval. `tofu-apply.yml` signs in only as `heisreal-dev`
identities (`tools/scripts/tests/tf-apply-order.test.mjs`), so it can't reach production. Outside
dev, `modules/bootstrap` (`production_approval.cel.tftpl`) gives `tf-deployer` and `tf-bunny` to
`tofu-apply.yml` only in a job that runs in the `production` GitHub environment, which must have a
required reviewer; `tofu-drift.yml` still plans unattended.

**`tofu-apply.yml` (merge → plan → apply).**

- **One run per merge.** Release Images runs on every push to `main` (it skips the build when no
  service changed: under a minute), and its completion, success or failure, starts the run. There's
  no push trigger, so a merge no longer starts a second run that holds the queue or plans before
  the images exist.
- **One run at a time** (concurrency group `tofu-apply`, never cancelled in progress). GitHub keeps
  at most one pending run and drops older pending ones, which loses nothing because:
- **every run plans every root** at `main` HEAD, resolved once by the first job (gcp, bunny, stripe,
  axiom, openrouter, cluster and cloudflare; images only when dispatched with `images`; never bootstrap or org). Unchanged roots say "No
  changes" and skip their apply. If `main` moved past the merge that started the run, the first
  job waits for the new HEAD's Release Images (`tools/scripts/gh-wait-run.sh`); unless it
  succeeded, nothing plans (re-run Release Images: its completion starts a new run).
- **The CI gate.** No apply runs unless `ci.yml` passed on `main` for the target commit. The `ci`
  job waits for it beside the plans, so the wait mostly overlaps them; every
  apply job and wave 1's stages need it (`tools/scripts/tests/tf-apply-order.test.mjs`). If CI
  failed (say a flaky test), nothing applies and the run is red: re-run CI's failed jobs, and once
  it's green dispatch "OpenTofu apply". If `main` moved on
  meanwhile, the run applies nothing and the newer run deploys.
- **Two waves.** Wave 1: gcp, bunny, stripe, axiom and openrouter plan in parallel; if any changes, `go-1`
  checks, once CI has finished, that the run is still `main`'s newest, then each applies their saved plans, **bunny first**: gcp applies
  once bunny applied or had no changes (bunny grants gcp's services access to keys they read at
  start-up, e.g. api-user's link-signing keys; a failed bunny plan or apply holds gcp back, and
  wave 2 with it, until a dispatched run; `tools/scripts/tests/tf-apply-order.test.mjs`). Wave 2: cluster, cloudflare (and images)
  read gcp's outputs and always **apply after** gcp's apply. When gcp's plan changes nothing but
  Cloud Run service and job images (in place) and no output, they plan **as soon as gcp's plan is
  ready**, beside the CI wait (`plan-cluster`, `plan-cloudflare`, `plan-images`), and those saved
  plans apply; otherwise they plan after gcp's apply, against its fresh outputs (the `-late`
  jobs). `plan-gcp` decides with `tools/scripts/tf-wave2.sh` (CIT4 D, 12 December
  2026; OpenTofu doesn't check this rule, so keep the script strict:
  `tools/scripts/tests/tf-wave2.test.mjs`). If either changes, `go-2` checks again once gcp's
  stage is ok, and they apply.
- **Each apply applies exactly its saved plan** (KMS-encrypted, in `gs://heisreal-dev-tfstate/plans/`,
  `dev/bunny/plans/` for bunny or `dev/openrouter/plans/` for openrouter; unused plans expire after 7 days). OpenTofu refuses it as
  stale if another apply changed the state meanwhile (in practice a local `tf.sh <root> apply`
  while the run waited on CI). Then gcp, bunny, stripe, axiom, openrouter and cluster plan again at the same
  commit and apply that second plan (`tools/scripts/tf-apply.sh`), so the run doesn't fail; the
  summary says "Saved plan is stale" and lists the second plan. If the other apply already made
  the changes, nothing more is applied. After a gcp re-plan, cluster and images plan again
  after gcp's apply (`plan-cluster-late`, `plan-images-late`) even if gcp chose early, and the
  early plans are not applied: they read gcp's outputs, and OpenTofu doesn't mark them stale
  when gcp's state changes (`tools/scripts/tests/tf-apply-wave2.test.mjs`). Dev only: a
  production apply applies exactly the plan a person approved. images still applies only its
  saved plan.
- **A state lock held elsewhere is waited for.** In GitHub Actions, `tf.sh` gives every `plan` and
  `apply` that takes the lock `-lock-timeout=5m`, so a local plan or apply on a developer's
  machine makes the run wait for it instead of failing at once (run 49360370203). A lock still
  held after 5 minutes (a crashed run's, say) fails the job as before; release it with
  `tf.sh <root> force-unlock <id>` once nobody is using it. Plans with `-lock=false` take no lock
  and don't wait. Locally, tofu still fails at once (`tools/scripts/tests/tf-sh.test.mjs`).
- **Superseded runs.** If `main` moves before a wave applies, its plan summaries say **"⚠ superseded by
  <sha>: this run applies nothing; the next run plans again."** and `go-1`/`go-2` apply nothing.
  Then the `superseded` job warns "Superseded by run N: …" and fails on purpose, so the run is red
  rather than a green tick. Its summary names the roots that applied, failed or weren't applied (a
  failed or cancelled apply may have changed some resources, so it never says "nothing applied"
  then). If one failed, read that job's log; otherwise nothing is needed: the newer run plans `main` HEAD.
- **Failed, stopped, stale or superseded stops every later stage** (`tools/scripts/tf-stage.sh`;
  the `stage-*` jobs write each root's result to the summary). A stopped wave 1 skips wave 2.
- **To recover from anything** (a failed or superseded run, or a CI run re-run green):
  Actions → "OpenTofu apply" → Run workflow. It plans everything again.

**`tofu-drift.yml`** runs a full-refresh plan without the lock; any change fails the job and the
summary lists the addresses. bootstrap is included read-only (as `tf-planner`); images never (its
plan compares local build output). A Cloud Run image diff on gcp usually means a newer image is in
`apps` than the one deployed: the next `tofu-apply.yml` run plans it.

**The automatic `cluster` plan (the `plan-cluster` job in `tofu-plan.yml`), and why it's safe.** The kustomization provider diffs with
server-side dry runs, and Kubernetes authorises a dry run exactly like the real request, so the
identity that plans the cluster root, `tf-cluster-planner`, needs create/patch RBAC. Three layers
keep that from becoming write access:

1. **Kubernetes, by construction:** a ValidatingAdmissionPolicy rejects **every write from
   `tf-cluster-planner` that isn't a dry run**, in every namespace and for every kind. Its Role is
   namespaced to `database`: get, create and patch on the overlay's kinds (ConfigMaps,
   ServiceAccounts, Services, ResourceQuotas, the StatefulSet, Jobs, the CronJob,
   NetworkPolicies, ExternalSecrets, the SecretStore). No Secrets, no list, no delete, nothing
   cluster-scoped, and no Kubernetes IAM role: its Google IAM is a custom role that can only
   reach the cluster's API. So even a stolen token can only read those objects and send dry runs:
   it can't start a Job or Pod (which could mount credentials) or change anything. Both live in
   `modules/cluster/planner_dry_run_policy.yaml.tftpl`, tested on a kind cluster in CI
   (`modules/cluster/tests/planner-dry-run-only.sh`).
2. **Google:** the token can only be exchanged for `tf-cluster-planner` through
   `attribute.cluster_plan_gate` (`modules/bootstrap/ci_identity.tf`): environment
   `cluster-plan` and this repository (`modules/bootstrap/cluster_plan_gate.cel.tftpl`, tested with
   GitHub claim fixtures in `modules/bootstrap/tests/`, run by `ci.yml`). (It also names the
   workflow file and the event, but on a
   pull request the workflow comes from the PR's own branch, so those are no boundary: anyone who
   can push a branch can edit the job. The environment and layer 1 are.)
3. **GitHub:** the `cluster-plan` environment requires a reviewer (Joel) for every run, including
   a PR that edits the workflow: GitHub only issues a token with that environment once the run is
   approved. Fork PRs get no OIDC token at all, and the job runs only for this repository's own
   PRs, once the repository variable `CLUSTER_PLAN_ENABLED` is `true`.

**Verify after applying the cluster root** (`kubectl auth can-i` doesn't see admission
policies, so try a real write as the planner; you, as a cluster admin, may impersonate it):

```bash
P=tf-cluster-planner@heisreal-dev.iam.gserviceaccount.com
kubectl -n database create configmap planner-probe --from-literal=a=1 --as "$P" --dry-run=server  # allowed
kubectl -n database create configmap planner-probe --from-literal=a=1 --as "$P"   # must be refused:
#   … denied request: tf-cluster-planner may only send dry-run requests
kubectl -n database get secrets --as "$P"                                         # must be forbidden
```

## Who can do what

| Identity                      | Used by                                                                  | Can reach                                                                                                                                                                                                                                                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| developers (`var.developers`) | people                                                                   | everything: project owners, `storage.admin` on the buckets, Token Creator on the CI identities, both KMS keys; organisation policies and log settings (granted by hand)                                                                                                                                                                |
| `tf-planner`                  | any workflow in this repository (`tofu-plan.yml`, drift)                 | `roles/viewer`, `iam.securityReviewer`, read state (not `dev/bunny/`, `dev/openrouter/` or `org/`), `tofu-state`, bucket metadata; reads the organisation's policies and log settings. No secret values or backups                                                                                                                     |
| `tf-cluster-planner`          | `tofu-plan.yml` on PRs, in the `cluster-plan` environment                | the cluster's API (dry runs and reads in `database` only, see CI), read state (not `dev/bunny/`, `dev/openrouter/` or `org/`), `tofu-state`                                                                                                                                                                                            |
| `tf-deployer`                 | `tofu-apply.yml` and `tofu-drift.yml` on `main`                          | what the gcp, cluster, images, stripe, axiom, openrouter and cloudflare roots manage; state (not `dev/bunny/` or `org/`), `tofu-state`, saved plans in `plans/`; reads `stripe-api-key`, `axiom-terraform-token`, `openrouter-management-key` and `cloudflare-api-token`. No `bunny-*` secrets, no `tofu-bunny`, no bucket IAM changes |
| `tf-bunny`                    | `tofu-apply.yml` and `tofu-drift.yml` on `main`; developers              | the bunny root only: `dev/bunny/` (state, plans, logs), the `bunny-*` secrets, `tofu-bunny`; `iam.securityReviewer` for the never-public guard                                                                                                                                                                                         |
| `ci-image-pusher`             | `images.yml` on a push to `main`                                         | push to `apps`                                                                                                                                                                                                                                                                                                                         |
| `ci-snapshot-pusher`          | `snapshot-images.yml` (manual, any branch)                               | push to `apps-scratch`                                                                                                                                                                                                                                                                                                                 |
| `ci-dev-seeder`               | `reset-dev-data.yml`, `dev-behavioural-tests.yml` (dispatched on `main`) | run and watch the `dev-seed` Cloud Run Job only (granted on that Job by the gcp root), with overrides, used only to choose the dataset: no secrets, no logs                                                                                                                                                                            |
| `ci-dev-tester`               | `dev-behavioural-tests.yml` (dispatched on `main`)                       | read the two staff test accounts' addresses, `test-moderator-email` and `test-admin-email` (granted on those secrets only by the gcp root)                                                                                                                                                                                             |
| `ci-posture-scan`             | `cloud-posture.yml` (scheduled or dispatched on `main`); developers      | the project's settings and IAM policies (`postureReader`, `modules/bootstrap/posture.tf`): no secret values, objects, logs, state, table rows or cluster contents; add (never read or replace) objects in `heisreal-dev-posture`                                                                                                       |

The gates are CEL expressions over GitHub's OIDC claims (`modules/bootstrap/*.cel.tftpl`, tested
with claim fixtures in `modules/bootstrap/tests/`): ref, workflow file and event. In dev,
environments aren't part of the deploy and bunny gates; outside dev, `tofu-apply.yml` must run in
the `production` environment (its manual approval).

- **tf-deployer** has custom roles that manage secrets and buckets **without reading secret values
  or backups**, and it may grant only the GKE node role at project level. Its secrets and buckets
  roles carry IAM conditions that exclude every `bunny-*` secret and the state bucket, and its
  state-bucket binding excludes `dev/bunny/` (`modules/bootstrap/ci_identity.tf`, `state.tf`). GKE
  admin also lets it read in-cluster Kubernetes Secrets, which ESO copies from Secret Manager.
  **tf-deployer could grant itself access to Bunny through its service-account roles. That's
  accepted.** It would take a change to code on `main`, merged after review.
- **Backups bucket:** only the backup job (create-only) and developers (restores).
- **Private dev dataset** (`heisreal-dev-seed-private`): only the dev-seed Job (read) and developers
  (upload). No CI identity reads it.
- **`dev/bunny/`:** readable by developers and `tf-bunny`, and by Google-managed service agents
  acting for their own services; its state is encrypted with `tofu-bunny`, which only developers
  and `tf-bunny` can use. Object names stay listable for the other CI identities, contents don't.

## Posture scan

Prowler checks the project's settings every Monday (`.github/workflows/cloud-posture.yml`,
`tools/scripts/cloud-posture.sh`, `tools/prowler/`). Findings never fail the run. A scan that broke,
checked nothing or left a setting unread does: a warning or error `tools/prowler/expected-errors.txt`
doesn't name, or a MANUAL result for a check `tools/prowler/judgement-checks.txt` doesn't name. Results go
only to `gs://heisreal-dev-posture` (London; one archive per run, kept a year): the logs and
artifacts are public, so neither shows a finding. Only developers can read the bucket; tf-deployer's
bucket role excludes it, as it does the state bucket.

| Task                             | How                                                                                                         |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Read the latest results          | `gcloud storage ls gs://heisreal-dev-posture/`, then `gcloud storage cp` the newest and open `posture.html` |
| Run it now                       | Actions → "Cloud posture" → Run workflow on `main`                                                          |
| Run it locally, as CI's identity | install with `cloud-posture.sh install`, then `prowler gcp --impersonate-service-account ci-posture-scan@…` |
| Mute a false finding             | `tools/prowler/mutelist.yaml`, by exact resource, with reason and evidence; never a real one (PRIN-17)      |

`ci-posture-scan`'s role lists exactly the calls Prowler makes. When an update needs another, the
run fails on its permission error; add the permission to `posture.tf` if it reads settings only
(`tests/posture_access.tftest.hcl` refuses the rest) and apply bootstrap.

## Dev data

The `dev-seed` Cloud Run Job (`modules/gcp/dev_seed.tf`, app `apps/dev-seed`) resets the dev
database to the dummy dataset, or to the private one in the bucket `heisreal-dev-seed-private`
(`apps/dev-seed/README.md`, "The private dataset"), in one transaction. Dev only: `dev_seed` in the gcp module and
`dev_seed_login` in the cluster module refuse any project but `heisreal-dev` (tested in
`modules/cluster/tests/dev_seed.tftest.hcl` and `modules/db-identity/tests`). The Job signs in as `dev_seed`, a system user (EDITOR) that SurrealDB's
startup init creates only with `dev_seed_login`; its password is `surreal-dev-seed-password`.
Starting the Job is an operation, not an infrastructure change: no apply. `ci-dev-seeder` may
start it from "Reset dev data" and "Dev behavioural tests" on `main`, nothing else. Media were
uploaded once by a developer (`apps/dev-seed/README.md`). Each reset copies the dummy stories' pictures
into the stories' folders in the images zone, so the Job reads `bunny-storage-password`.

The Job also makes dev's two staff test accounts in Clerk (`modules/gcp/test_staff.tf`,
`apps/dev-seed/README.md`, "Signing in as staff"). Their addresses are the secret: OpenTofu makes
them, write-only. To change both, bump `test_staff_rotation`, apply, then run "Reset dev data".

## Project defaults

`modules/bootstrap/project_defaults.tf` turns on OS Login for the project and disables Google's two
default service accounts: the Compute Engine one and the App Engine one. Nothing runs as them, so name
an account on anything new that would otherwise use one, such as a Cloud Build build
(`--service-account`). To undo it, set the account to `false` in `default_service_accounts_disabled` in
`live/<env>/bootstrap/main.tf` and apply bootstrap locally. Removing its line leaves the account
disabled: OpenTofu only forgets it.

OpenTofu adopts the accounts and never makes or deletes one. If one is missing in Google Cloud, the plan
fails and says what to do. A new environment lists an account only once Google has made it.

## Who read what

`modules/bootstrap/audit.tf` makes Google record each read of a secret's value or a stored file, and each
use of a KMS key, with the identity that did it. Two reads of files name less: a signed link names the
account that signed it, not who opened it, and Google hides the identity of a browser download made with a
Google sign-in outside its console. To read the entries (needs `roles/logging.privateLogViewer` or owner):

```sh
gcloud logging read 'LOG_ID("cloudaudit.googleapis.com/data_access")
  protoPayload.serviceName="secretmanager.googleapis.com"' --project heisreal-dev --freshness 1d \
  --format 'table(timestamp, protoPayload.authenticationInfo.principalEmail, protoPayload.methodName, protoPayload.resourceName)'
```

Use `storage.googleapis.com` for files and `cloudkms.googleapis.com` for keys.

## Database on Spot

SurrealDB runs on Spot in dev and production (Joel, 2026-11-07); see
[infra/k8s/surrealdb/README.md](../k8s/surrealdb/README.md), "Spot restarts". OpenTofu adds one
thing: the log-based metric `heisreal-<env>/database-spot-reclaims`, counting Google's
`compute.instances.preempted` records for the cluster's nodes. It lives in the **bootstrap** root
(`modules/bootstrap/logging.tf`) with the project's other logging settings, because tf-deployer
can't write logging config; apply bootstrap locally to create it. When production is set up, its
SurrealDB and External Secrets go on Spot like dev's (no prod resources exist yet).

## Housekeeping

The `housekeeping` Cloud Run Job (`modules/gcp/housekeeping.tf`, app `apps/housekeeping`) runs
the nightly chores: queued deletions (videos, pictures, Clerk accounts),
abandoned drafts and orphaned story videos at Bunny
([docs/runbooks/media.md](../../docs/runbooks/media.md), "Replaced and orphaned videos"). Cloud
Scheduler starts it at 03:30 London time; both are in `europe-west2`, written out in OpenTofu.

- **Identities.** `housekeeping` runs the Job: it reads `surreal-housekeeping-password` (granted
  here), `bunny-stream-api-key` (granted by the bunny root's `stream_key_readers`, which accepts
  only this account and api-admin's) and `bunny-storage-password` (the bunny root's
  `storage_password_readers`, the same and dev's dev-seed: to delete the images-zone folders of stories that are gone; it gets the zone from
  `api_user_image_uploads`, and without that, picture deletions wait in the queue), and signs in as `service:housekeeping`, whose permissions are
  the table permissions in [libs/database/schema](../../libs/database/schema). `housekeeping-scheduler` is
  Scheduler's: `run.invoker` on this Job only, so it can start it (without overrides) and nothing
  else. Scheduler calls the Cloud Run Admin API's `jobs.run` with an OAuth token (a Google API
  takes OAuth, not an OIDC ID token).
- **Settings** (`housekeeping` in the gcp module): `schedule`, `dry_run` (only logs what it would
  delete; off in dev since Joel's 2026-11-07 decision, [apps/housekeeping/README.md](../../apps/housekeeping/README.md)) and `max_deletions` (per chore per run,
  1–500; default 50).
- **Turning it on, in order:** (1) bootstrap, locally: enables `cloudscheduler.googleapis.com`
  and gives tf-deployer `roles/cloudscheduler.admin`. (2) This module's gcp and cluster applies:
  the two accounts, the database password, the Job and its trigger; the startup init writes the
  `service:housekeeping` login, and the migrate Job waits for it. Until (3) the Job runs Google's
  sample job. (3) A follow-up change, once Release Images has built `housekeeping`: select it in
  `images.auto.tfvars` and add `stream_key_readers = ["serviceAccount:housekeeping@…"]` to the
  bunny root. Not in the same apply as (2): `tofu-apply.yml` applies gcp and bunny side by side,
  and a grant to an account that doesn't exist yet fails.
- **Run it now:** `gcloud run jobs execute housekeeping --region europe-west2 --wait`; the logs are
  one JSON line per chore with counts and ids only.

## Media ready

`modules/gcp/media.tf` (`media_ready` in the gcp root; plan:
`project/context/research/m2-media-ready-plan.html` and `media-worker-final.html`; how to run it:
[docs/runbooks/media.md](../../docs/runbooks/media.md), "Media ready"). Bunny posts video events to
api-user, which writes a job to the `mediaJob` table and queues it; the media worker on Joel's
machine pulls it and calls the result writer on Cloud Run directly, which writes
the answer. No answers queue and no dead letters (Joel, 2026-11-07): the job table records
failures, and a job gives up after 3 (the retries rule).

- **Topic** `media-jobs`: messages stored in London only (`allowed_persistence_regions`,
  `enforce_in_transit`; the UK guard checks it) and kept 31 days.
- **Subscription** `media-worker-media-jobs` (pull, the worker's, in order per story, the ordering
  key; never expires, so a long holiday with the machine off doesn't delete it). Named as Dapr's
  GCP Pub/Sub component names it, `<consumerID>-<topic>`; Dapr may not create it itself. A job the worker doesn't
  mark taken is redelivered, backing off from 10 seconds to 10 minutes; no dead-letter policy.
- **Topic** `transcribe-jobs` and **subscription** `media-worker-transcribe-jobs` (TC9): transcribe
  jobs only, on the same terms (London only, 31 days, in order per story, never expires, same
  backoff, no dead letters), with a 10-minute ack deadline because a transcription runs about as
  long as the file plays (Dapr's client extends the lease while the worker is on it). Only a media
  worker with transcription turned on pulls it (`TRANSCRIBE_ENABLED`, docs/runbooks/media.md,
  "Transcription on or off"); nothing names a machine. api-user, the result writer and
  housekeeping send transcribe jobs here and every other kind to `media-jobs`, so a long
  transcription never holds back a story's check and render jobs.
- **Identities:** `media-worker` pulls its subscription and may call the result writer
  (`run.invoker` on it), and nothing else (the bunny root's `readonly_key_readers` adds Bunny's
  read-only key); `media_ready.worker_impersonators` (organisation people
  only) may act as it with their own gcloud login, so no key file exists; the worker itself
  now signs in with its own certificate ("Worker identity" below). `workflow` runs the
  result writer and reads only its database password. The result writer takes traffic from the
  internet (the worker is off Google Cloud), and Cloud Run refuses anyone without a Google ID token
  of `media-worker` before our code runs. api-user, the result writer and housekeeping may publish
  to `media-jobs` and `transcribe-jobs`; `media-worker` pulls both subscriptions.
- **Keys:** `bunny-stream-readonly-key` (bunny root) holds the library's read-only key, which Bunny
  signs its webhooks with. Only api-user and media-worker may read it (`readonly_key_readers`).
- **Turning it on, in order:** (1) bootstrap, locally: gives tf-deployer `roles/pubsub.admin`.
  (2) Merge: wave 1 applies bunny (the key's secret, api-user's access, the library's
  `webhook_url`) and then gcp (the topic, identities, the result writer). api-user reads the key when
  a webhook comes, so the order doesn't matter to it. (3) Only then add media-worker to
  `readonly_key_readers` (its account must exist first; done on dev).

## Worker identity

The worker shell's key and signer (`shell-ca`, in the same key ring, and `shell-signer`;
`modules/gcp/shell_signer.tf`) are described in "Cloudflare (worker shell)" below and in
[docs/runbooks/worker-os.md](../../docs/runbooks/worker-os.md), "Shell".

`modules/gcp/worker_identity.tf` (`worker_identity` in the gcp root; Joel 2026-11-08,
`project/context/research/worker-and-gcloud-sign-in.html`; how to run it:
[docs/runbooks/media.md](../../docs/runbooks/media.md), "Worker identity"). The media worker signs in
with its own certificate, not a person's login and not a Google key file.

- **Authority:** KMS key `worker-identity/worker-ca` (London, EC P-256, software, never
  destroyed). Only `cert-signer`'s and `worker-enrol`'s accounts may sign with it (authoritative key policy);
  developers reach it through `roles/owner` for `worker-identity.sh enrol` and `ca`. Its public
  certificate is `live/dev/gcp/worker-ca.pem`.
- **Google's side:** workload identity pool `workers`, provider `worker-ca` trusting only that
  certificate; the certificate's subject CN is the principal, and the provider's condition lets
  only names in `worker_identity.machines` in. Each name holds `roles/iam.workloadIdentityUser` on
  `media-worker` only. The pool is global IAM configuration (no data), like GitHub's.
- **cert-signer** (Cloud Run, London, `apps/cert-signer`): one route
  (`libs/contracts/openapi/cert-signer.yaml`); only `media-worker` may call it; no database, no VPC
  access. Its settings are the KMS key version, the authority's certificate, the same machine
  list, `certificate_lifetime_hours` (default 24) and its records bucket.
- **worker-enrol** (Cloud Run, London, `apps/worker-enrol`; CWA-4, WES-1, WES-2): one route,
  `POST /v1/enrolments` (`libs/contracts/openapi/worker-enrol.yaml`), open to the internet
  (`invoker_iam_disabled`, as the public APIs; at most one copy), so a church machine with no
  Google identity yet can ask for its first certificate. It signs only for a name listed in
  `worker_identity.machines` with that machine's `public_key` (CWA-23), with the same KMS key, and
  records the certificate as the machine's newest in the records bucket. Its settings: the KMS key
  version, the authority's certificate, `ENROL_MACHINES` (name to key, only machines listed with a
  key), the lifetime, `RENEW_EVERY_HOURS` (6), `ENVIRONMENT` and the records bucket. A machine
  listed without `public_key` (the owner's own, `"joel-pc" = {}`) is enrolled by hand only.
- **Records bucket** `<project>-worker-certificates` (London, uniform access, public access
  prevented, no versioning; "newest only", Joel 2026-11-09): one small JSON object per
  machine holding the newest certificate issued for it (public), its serial and expiry, the
  SHA-256 of its key and the serial of the certificate it replaced (no personal data; the last
  two let a retry after a lost reply get the same certificate back, Joel 2026-11-09). `cert-signer` renews only that certificate and updates the object only if nobody changed
  it since it read it (a generation precondition). Only `cert-signer` and `worker-enrol` are granted on it
  (authoritative bucket policy, `roles/storage.objectUser`); developers reach it through their
  project-level `storage.admin` when `worker-identity.sh enrol` overwrites a machine's record.
- **Dashboard:** two log-based metrics (`worker-certificates-issued`, `-refused`) charted at the
  bottom of the "heisreal-dev: health" dashboard. No alert policy (alerts aren't decided yet).
- **tf-deployer's rights** (bootstrap): `roles/iam.workloadIdentityPoolAdmin` (project-wide:
  Google can't limit it to one pool), a custom role on the `worker-identity` key ring only (IAM
  condition; the `tofu-state` and `tofu-bunny` keys stay out of reach), and a custom role for
  log-based metrics only. That role doesn't sign, but it sets the signing key's IAM, so
  tf-deployer could grant itself signing. Accepted (Joel 2026-11-09): it already deploys
  every service and is trusted to manage the signing setup.
- **Turning it on, in order:** (1) bootstrap, locally (tf-deployer's rights). (2) Apply gcp: the
  key ring, key, records bucket and cert-signer's account. (3) `tools/scripts/worker-identity.sh ca`, commit
  `worker-ca.pem`, apply gcp: the pool, provider, cert-signer and the machines' grants (cert-signer
  runs Google's placeholder until `cert-signer = "main"` is in `images.auto.tfvars`, after its first
  Release Images build; `worker-enrol` the same). (4) Enrol each machine. (5) Then `media_ready.worker_impersonators` can be
  emptied, so no person's login can act as the worker.

## Encryption

State and saved plans are encrypted with Cloud KMS (`gcp_kms` key provider, `aes_gcm`, enforced:
no root reads or writes plaintext). Each root's config is in `live/dev/<root>/encryption.tf`.

| Key (keyring `tofu`, europe-west2) | Encrypts                                        | Who can use it                                                |
| ---------------------------------- | ----------------------------------------------- | ------------------------------------------------------------- |
| `tofu-state`                       | bootstrap, gcp, images and cluster state; plans | developers, `tf-deployer`, `tf-planner`, `tf-cluster-planner` |
| `tofu-bunny`                       | bunny state and plans                           | developers, `tf-bunny`                                        |

- Every reader needs `cloudkms.cryptoKeyEncrypterDecrypter`: OpenTofu calls `Encrypt` on every run.
- Both keys rotate yearly. **Rotation doesn't re-encrypt** old states, plans or object generations,
  so **never disable or destroy a key or any key version**: every version must stay enabled.
  `roles/owner` can disable and destroy them, so this rule is followed by hand. A destroy is
  scheduled for 120 days (the maximum) and can be undone in that window ([Break-glass](#break-glass-recover-a-kms-key-version)).
- The keyring, keys and key IAM carry `prevent_destroy` and `destroy = false`: removed from config,
  they're only forgotten, never destroyed. **Never revert bootstrap wholesale.**
- About £0.05 a month per active key version (Google lists $0.06; $1 = £0.7698, xe.com mid-market, 5 December 2026).
- A broken encryption block passes `validate` (it isn't evaluated offline); only a plan against the
  real backend tests it. A corrupted state object is restored from its previous generation:
  `gcloud storage ls -a gs://heisreal-dev-tfstate/dev/<root>/default.tfstate`, then
  `gcloud storage cp 'gs://…/default.tfstate#<generation>' gs://…/default.tfstate`. Don't copy
  bunny state to disk: it holds keys.

## Break-glass: recover a KMS key version

This is the only change allowed outside OpenTofu (Clerk config is the other standing exception).
Key versions aren't OpenTofu resources, so there's nothing to import.

**When:** a version of `tofu-state` or `tofu-bunny` is `DESTROY_SCHEDULED` (you have 120 days) or
`DISABLED`. Symptom: plans fail with a KMS decrypt error.

**Who:** a developer (project owner; `roles/owner` holds `cloudkms.cryptoKeyVersions.restore` and
`.update`). Tell Joel first.

1. Find the version:

   ```bash
   gcloud kms keys versions list --key tofu-state --keyring tofu --location europe-west2 --project heisreal-dev \
     --format='table(name.basename(),state,destroyTime)'
   ```

2. If it is `DESTROY_SCHEDULED`, restore it. A restored version comes back `DISABLED`:

   ```bash
   gcloud kms keys versions restore <v> --key <key> --keyring tofu --location europe-west2 --project heisreal-dev
   ```

3. Enable it (also the fix for a plain `DISABLED` version):

   ```bash
   gcloud kms keys versions enable <v> --key <key> --keyring tofu --location europe-west2 --project heisreal-dev
   ```

4. Confirm there is no drift: `tools/scripts/tf.sh bootstrap plan -detailed-exitcode` → 0, then plan
   every root (`tf.sh <r> plan -lock=false -detailed-exitcode`, bunny as tf-bunny) with the same
   results as before.
5. Record what happened and why in a ticket in the private `project` repository.

Anything else (key IAM, key settings, a key dropped from config) goes through OpenTofu: fix the
code and apply bootstrap. A key removed from config is only forgotten (`skip_destroy`); adopt it
again with an `import` block.

## Bunny.net

`live/dev/bunny` (module `modules/bunny`) holds the dev media services: Stream library
`heisreal-dev-media` (video and audio), storage zone `heisreal-dev-image-store` (Standard tier,
London, S3-compatible, no replication) and pull zone `heisreal-dev-images`
(`heisreal-dev-images.b-cdn.net`, EU + US routing) in front of it. The storage zone isn't called
`-images` because Bunny still reserves that name from the first account, deleted on 2026-10-25;
the pull zone kept it, so the images CDN host didn't change. The library's own storage zone, where
its videos live (`vz-…`, made by Bunny with the library), is declared too and adopted with an
`import` block in `live/dev/bunny`: Bunny puts Stream storage in Frankfurt (`DE`, EU) and neither
its API nor the provider lets us choose, so it's written down to make where the videos live
visible and any change drift. No replication regions (they can't be removed again and cost extra),
and `prevent_destroy`, since destroying it deletes every video. No custom hostnames.
Transcription, smart titles/descriptions, content tagging, early play, premium
encoding, Optimizer, Origin Shield, Perma-Cache and WebSockets are all set off explicitly, so
turning one on in the dashboard shows up as drift. (Automatic chapters and moments aren't in the
provider; both are off by default and would switch transcribing on, which shows as drift.)
MP4 fallback is on (Joel 2026-11-06): Bunny stores an MP4 per encoded resolution
(`<video id>/play_<height>p.mp4`) for "Download my data", behind the same CDN token as every
other Stream file. Requests without a `Referer` are allowed (`direct_url_file_access_blocked =
false`), since links opened from the downloaded file send none; the token still guards each file.
Kept originals are on (`original_files_keep = true`, Joel 2026-11-17): Bunny keeps each
video's original upload for later social media processing; deleting the video deletes it too.
Sending a video or audio story needs it on: api-user checks the original's size
(`docs/runbooks/media.md`, "Size check at submit").
Caption files (`.vtt`) are never cached: one edge rule on the library's own pull zone,
`captions_never_cached` (TC17; `docs/runbooks/media.md`, "Captions at Bunny"). The root manages that
rule only, not the pull zone or Bunny's own rules on it.

**Keys and state.** The provider stores the library keys, the zone passwords and the pull zone's
token key in state, with no write-only alternative: the approved exception in `infra/terraform/AGENTS.md`.
Mitigation: only developers and `tf-bunny` can read `dev/bunny/` or use `tofu-bunny`, which
encrypts its state and saved plans; CI gets `tf-bunny` only on `main`, in `tofu-apply.yml` and
`tofu-drift.yml`, never on a PR; and debug logs are refused. The account API key lives in Secret
Manager (`bunny-account-api-key`, container from the `bootstrap` root) and reaches the provider
through an `ephemeral` read, so it's in neither state nor plans. The keys the apps will need are
copied into Secret Manager with write-only versions; apps read them through `libs/secrets`.
`bunny-stream-api-key` and `bunny-storage-password` (uploads) are read by api-user
(`upload_key_readers`, which accepts nothing but this project's api-user service account) and,
each on its own grant, by the housekeeping Job and api-admin (`stream_key_readers`,
`storage_password_readers`: only this project's housekeeping and api-admin accounts, and for the zone
password in dev also dev-seed's). api-admin
reads them for an Admin's Delete, which removes the story's videos and picture folder at once
(Joel 2026-11-14; the gcp root's `api_admin_story_deletes` names them to it).
`bunny-stream-token-key` and `bunny-images-token-key` are read by api-public-read,
api-user and api-admin (moderators' one-hour links, M3) (`signing_key_readers`). Each is a grant on one secret, made by this root.

**The never-public guard.** Before every plan the root reads the IAM policies of the state bucket,
the project, the `tofu` keyring and both keys, and every `bunny-*` secret, and refuses to plan if
`allUsers` or `allAuthenticatedUsers` holds any role on any of them (`modules/bunny-state-guard`,
tested offline). Organisation-level checks are in `tools/scripts/check-bunny-fences.sh` (below);
`tf-bunny` has no organisation permission.

**Running it.** `tools/scripts/tf.sh bunny <command>` runs as `tf-bunny` by default, from any
branch. `tf.sh bunny-cli <args>` runs the bunny CLI with the account key in `BUNNYNET_API_KEY` for
that one process, so you never need `bunny login`, a profile or a `.env` file.

**In CI (public logs).** Bunny jobs mask every `bunny-*` secret before any tofu step, and the five
keys from state (the five sensitive attributes and the Stream pull zone's key) right after `init` (`tf.sh bunny-mask`). Masking is a backstop (it misses encoded
or split values), so tofu's own output never goes to the public log either: it goes to a private
raw log, and the summary gets only `tf.sh bunny plan-summary` (addresses, actions, a count), an exit
code and the log's name. No Bunny plan is ever an artifact.

**Reading the raw logs.** `gs://heisreal-dev-tfstate/dev/bunny/logs/<run_id>-<attempt>-<job>.log`
(`plan-bunny`, `apply-bunny`, `drift-bunny`), readable by developers and `tf-bunny`. A failed job's
summary names the file. They can hold Bunny keys in provider errors, so read them in the terminal
and don't paste them anywhere:

```bash
gcloud storage ls gs://heisreal-dev-tfstate/dev/bunny/logs/ | tail
gcloud storage cat gs://heisreal-dev-tfstate/dev/bunny/logs/<run_id>-<attempt>-plan-bunny.log | less
```

They're deleted after 7 days (about 14 more with versioning and soft delete), as are unused
saved plans under `dev/bunny/plans/`.

| Task                           | How                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First setup (once)             | apply `bootstrap` (private state prefix, tf-bunny, `tofu-bunny`, secret container), add the account key (next row), then `tf.sh bunny init` and `apply`                                                                                                                                              |
| Add or replace the account key | `jq -j .profiles.default.api_key ~/.config/bunnynet.json \| gcloud secrets versions add bunny-account-api-key --project heisreal-dev --data-file=-` (from a `bunny login` profile; never echo it), then `bunny logout`                                                                               |
| Check the AI features are off  | `tools/scripts/tf.sh bunny-cli api GET /videolibrary/<id> \| jq '{EnableTranscribing, EnableTranscribingChaptersGeneration, EnableTranscribingMomentsGeneration, EnableContentTagging, KeepOriginalFiles, EnableMP4Fallback, ReplicationRegions}'` (keep the filter: the response includes the keys) |
| Rotate a library or zone key   | reset it at Bunny (`tf.sh bunny-cli ...`), then let `tofu-apply.yml` (or `tf.sh bunny apply`) apply it: the new value becomes a new secret version; disable the old one once services restarted                                                                                                      |

**Check the fences after applying `bootstrap`** (and after the bunny root):
`tools/scripts/check-bunny-fences.sh`. Read-only, it impersonates `tf-deployer` and `tf-bunny` for
five minutes and checks that tf-deployer still has no route to anything Bunny's while its own
secrets, buckets and state stay manageable; that tf-bunny reaches exactly the bunny root's state,
the `bunny-*` secrets and `tofu-bunny`; and, as you, that nothing in the organisation's policy is
public. Policy Troubleshooter can't check these conditions: it doesn't fill in `resource.type`, so
it reports them as granted.

**Uploads (M2; services never handle media bytes, as in the prototype).** Both direct uploads
are **proven on dev** (2026-10-29): a real browser at web's dev origin uploads a 2-second clip by
TUS and a ~20 KB WebP by presigned PUT, with links signed the way api-user will sign them
(`apps/dev-seed/behavioural/upload-signing.ts`), checks they arrived and deletes them. Run it again
with `pnpm nx run dev-seed:upload-spike` (your gcloud ADC and ffmpeg; it reads the two upload
keys, so a developer runs it, not CI). It leaves nothing behind.

- **Video and audio (Stream TUS).** api-user creates the video (`POST
video.bunnycdn.com/library/{libraryId}/videos` with the library key; the title is the story id
  only) and returns `libraryId`, `videoId`, `expirationTime` and
  `signature = sha256(libraryId + libraryKey + expirationTime + videoId)` (hex). The browser
  POSTs to `https://video.bunnycdn.com/tusupload` with those as the `LibraryId`, `VideoId`,
  `AuthorizationExpire` and `AuthorizationSignature` headers, reads `Location` and PATCHes the
  bytes there. A wrong signature or a moved expiry answers 401, a past expiry 400. Bunny's CORS
  lets web's origin send these headers and read `Location`. **Lands in Frankfurt** (the library's
  storage zone, as London isn't possible), encoded by Bunny.
- **Images (S3 presigned PUT).** api-user signs a SigV4 query-string URL for
  `https://uk-s3.storage.bunnycdn.com/heisreal-dev-image-store/<key>`: access key = zone name,
  secret = `bunny-storage-password`, SigV4 region `uk`, `UNSIGNED-PAYLOAD`, and the signed
  headers `content-type`, `content-length` and `if-none-match: *`. The browser PUTs with
  `Content-Type` and `If-None-Match: *` (it sets `Content-Length` itself). **Lands in London**
  (the zone's only region, no replication).

What each presigned link enforces itself, and what api-user must check before it signs
(Joel 2026-10-28: "the main concern here is people spamming our video storage with tons of videos
and spiking cloud costs"):

| Bound         | Image (S3 PUT)                                                                                                                                                                                                                   | Video/audio (TUS)                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where it goes | the key api-user picked (another key: 403)                                                                                                                                                                                       | the video api-user created (another: 401)                                                                                                                                             |
| Size          | exact `Content-Length` (anything else: 403)                                                                                                                                                                                      | **not bound**: known only after upload, from Bunny's encoding result                                                                                                                  |
| Type          | exact `Content-Type` as declared (403 otherwise); the bytes aren't checked, so processing checks the real content                                                                                                                | **not bound**: junk ends as an encoding failure, refused at submit                                                                                                                    |
| Expiry        | `X-Amz-Expires`, a few minutes (expired: 403; Bunny refuses over 7 days, 400)                                                                                                                                                    | `AuthorizationExpire` (past: 400, moved: 401); about an hour                                                                                                                          |
| One use       | yes: a second PUT with the same link answers 412 (`If-None-Match: *` is signed; without it, a PUT is refused 403)                                                                                                                | **no**: an unexpired signature can upload again to the same video                                                                                                                     |
| Per account   | **api-user, before signing**: the draft is the person's and still a draft, and #118's limits model (admin-adjustable `submissionSettings`: 3 open drafts, 10 upload requests an hour, 1 submission a week; per-person overrides) | the same; and the video PR should keep **one video per draft item** (api-user reuses or deletes the draft's video before creating another), so repeated requests can't pile up videos |

Two things the spike found for later PRs: deleting a folder's last object by S3 leaves the empty
folder behind (Bunny's storage keeps it), so deletions (erasure) also delete the story's
folder through the Edge Storage API (`DELETE https://uk.storage.bunnycdn.com/<zone>/<folder>/`);
and Playwright can't load `libs/secrets` (a Nest provider), so the spike reads the two keys with
the Secret Manager client directly.

**Media token auth (M1 step 5).** Bunny refuses every media link without a valid `token`
and `expires` (403): the Stream player (`view_token_authentication_required`), Stream's CDN files,
HLS and thumbnails included (`cdn_token_authentication_required`; the player signs its own HLS
requests), and the images pull zone (`token_auth_enabled`, no IP binding). Unpublished media is
therefore unreachable: nobody issues links for it. The Stream key is the Stream pull zone's token
auth key (read with `data.bunnynet_pullzone.stream`; it signs both embed and CDN tokens); the
images key is the `images` zone's. api-public-read signs links for published stories, valid 6–7
hours (`apps/api-public-read/src/app/media`). Each switch is in `token_auth` (live root), so one
can be turned off on its own if Bunny's player ever stops signing its HLS requests. In M2, api-user
signs the person's own links with the same keys: short-lived ones for their drafts, and 7-day ones
in "Download my data" (MP4 copy, pictures).

Rollout, in order (a revision that can't read its keys doesn't start):

1. Merge the PR. `tofu-apply.yml` wave 1 applies `bunny` (token auth on, the two key secrets and
   api-public-read's access) and `gcp` (the new images; signing still off, so media URLs stay
   `null` as before). Turning token auth on breaks nothing: no page used media links yet.
2. A follow-up PR sets `api_public_read_media` in `live/dev/gcp/main.tf` (values from
   `tf.sh bunny output bunny`: `stream_library_id`, `stream_cdn_hostname`, `images_cdn_hostname`).
   Its gcp apply restarts api-public-read with signing on.
3. Run "Dev behavioural tests": `media.behaviour.ts` checks signed links load and unsigned or
   tampered ones get 403.

The player's controls are made 44 × 44 px (`apps/web/AGENTS.md` touch targets) by CSS in the library's
custom head (`player_custom_head`, `modules/bunny/player-head.html`; plain CSS, no script, checked
by the module's tftest). It targets the player's media-chrome element names, so a Bunny player
update could undo it: the behavioural media checks measure the real player on a 320 px phone.
The player's other settings (key colour, font, captions, controls) match the site theme; what
each is for: `docs/runbooks/media.md`, "The Stream player".

Rotating a token key: reset it at Bunny, apply bunny (new secret version), then start a new
api-public-read revision (keys are read at startup). Links signed with the old key stop working
at once.

### Site assets

Files that are part of the site itself (not stories) have their own place at Bunny:

- **Videos** go in the `site-assets` collection of the media library (`bunnynet_stream_collection.site_assets`
  in `modules/bunny`). Same library, so the same player, encoding and signed links as stories. Story videos
  never go in it.
- **Other files** (images and the like) go under the `site-assets/` path in the images storage zone. Folders at
  Bunny exist only as part of a file's path, so this is a naming rule, not a resource. They're served by the
  same signed pull zone.

**Add or replace a site video (dev):**

1. Upload it, with your own gcloud login (it reads `bunny-stream-api-key` from Secret Manager and never prints it):

   ```bash
   node tools/scripts/site-asset-upload.mjs ~/Downloads/HeIsReal-site-assets/<file>.mp4 \
     --title "The heart behind He Is Real" \
     --description "Stephen Linnecar, our founder, introduces He Is Real for anyone asking “Is God real?”: honest, personal stories, Next Steps, and an invitation to share your own story."
   ```

   Running it again uploads nothing if the collection already has a video with that exact title; it prints the
   video's GUID and whether Bunny has finished encoding it. It works on dev only (`--env`, `ENVIRONMENTS` in the
   script); add prod there when prod exists.

2. Put the GUID in `live/dev/gcp/main.tf` under its key in `site_videos`. Apply gcp: api-public-read gets
   `SITE_VIDEO_<KEY>`, and the page plays it (`GET /v1/site-videos/<key>`, a signed 6–7 hour link). Until then, or
   if api-public-read is down, the page shows "Video coming soon".

| Key             | Page       | Title at Bunny              | api-public-read gets       |
| --------------- | ---------- | --------------------------- | -------------------------- |
| `founder-intro` | About      | The heart behind He Is Real | `SITE_VIDEO_FOUNDER_INTRO` |
| `next-steps`    | Next Steps | Next steps with He Is Real  | `SITE_VIDEO_NEXT_STEPS`    |

A new kind of site video needs a key in five places: api-public-read's `SITE_VIDEO_KEYS`, the allowed keys of
`site_videos` in `modules/gcp` (and its test), `SiteVideoKey` in the contract and in `apps/web/src/lib/site-videos.ts`,
and the e2e stub (`apps/web/e2e/stub-api.mjs`). The page shows it with `SiteVideo`
(`apps/web/src/components/page/site-video.tsx`). api-public-read signs only those keys, so nobody can ask it to sign
any other video.

**Cost:** Bunny bills at least about £0.77 a month per account; dev usage (a few test files) stays under
it. Storage is about £0.008 per GB a month (Standard, one region), CDN about £0.008 per GB in EU/US, free
encoding. Bunny prices in US dollars ($1, $0.01); converted at $1 = £0.7698, xe.com mid-market, 5 December 2026.

## Stripe

Donations (Joel, 2026-10-29: Stripe's embeddable Buy Buttons, option A, replacing the custom
payment form in `project/context/research/donation-integration.md`). Stripe hosts every payment
page; no card data and no donor data reach our services, and there is no webhook yet (api-user's
comes with M4). **Dev is Stripe's sandbox only** (account `acct_1UUWPqQXwDT04lZZ`, "He is Real
Today sandbox"): no real money.

`live/dev/stripe` (module `modules/stripe`, Stripe's own provider `stripe/stripe`) makes:

| Object                           | What donors get                                                                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| product "Donation to He Is Real" | the name on Stripe's page and receipt                                                                                                   |
| one-off price + Payment Link     | GBP, "customer chooses price" from £1, starting at £10; the button says Donate (`submit_type = "donate"`)                               |
| monthly price + Payment Link     | £1 a month, and the donor chooses the quantity (1–999), starting at 10: 10 = £10 a month. A note beside Stripe's pay button explains it |
| donor portal configuration       | a login page (by email) where monthly donors change the quantity, update the card, see receipts or stop at the end of the paid month    |

Stripe can't let donors type a monthly amount: "customer chooses price" works for one-off
payments only, hence the £1 unit. Receipts are Stripe's own emails; card, Google Pay, Apple Pay
(through Stripe) and Link come from the account's payment method settings. Gift Aid isn't
collected yet; see "Later" below.

**The key.** The provider runs with a restricted key read from Secret Manager (`stripe-api-key`,
container from the bootstrap root, readable by tf-deployer only) through an `ephemeral` read, so
it's in neither state nor plans; the state holds Stripe IDs and public URLs only. The module
refuses to plan with a live key in dev (`sk_live_`/`rk_live_`; only the key's mode is checked,
never printed). CI masks the key before any tofu step (`tf.sh stripe-mask`). PRs never plan
stripe (tf-planner can't read the key); `tofu-apply.yml` plans it on `main` in wave 1, beside gcp
and bunny, and `tofu-drift.yml` checks it weekly.

**The buttons.** Stripe has no API for Buy Buttons, so they're made once in the Dashboard from
the Payment Links. Only their public IDs and the publishable key reach the site, through
`web_donations` in `live/dev/gcp` (web's `STRIPE_*` settings). /donate shows a "One-off |
Monthly" choice and only the chosen button (`?frequency=monthly` links straight to Monthly);
an option whose button isn't set is hidden, and with neither set the page keeps its "Giving
isn't open yet" placeholder. Stripe's script (`js.stripe.com`) loads on /donate only. The site
sends no Content-Security-Policy yet; when one comes, it needs `script-src` and `frame-src`
`https://js.stripe.com`.

| Task (owner: Joel)              | How                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First setup: the key (once)     | apply `bootstrap` (the secret container and tf-deployer's read). In the Dashboard, **in the sandbox**, Developers → API keys → Create restricted key with **Write** on Products, Prices, Payment Links and Customer portal (nothing else), then: `read -rsp 'Stripe key: ' k && printf %s "$k" \| gcloud secrets versions add stripe-api-key --project heisreal-dev --data-file=- && unset k` |
| First setup: the objects        | let `tofu-apply.yml` plan and apply `stripe` (or `tf.sh stripe apply`), then `tools/scripts/tf.sh stripe output stripe` for the two Payment Links and the portal URL                                                                                                                                                                                                                          |
| First setup: the buttons (once) | Dashboard (sandbox) → Payment Links → open each link → **Buy button** → Copy code. From each snippet keep `buy-button-id` (and the `publishable-key`, the same in both), put them and the portal URL in `web_donations` in `live/dev/gcp/main.tf`, and apply gcp                                                                                                                              |
| Rotate the key                  | create a new restricted key as above, add it as a new version (same command), roll the old one in the Dashboard                                                                                                                                                                                                                                                                               |

**The donor portal sets no `products` (provider bug).** Stripe's provider 0.3.0 never asks Stripe
to include the portal's `features.subscription_update.products` (Stripe leaves that field out
unless asked), so an apply that sets it always ends "Provider produced inconsistent result after
apply" and taints the portal (stripe/terraform-provider-stripe#53 and #54, open). So
`modules/stripe` leaves `products` out. **Dev keeps its stored products (1–999)**: its portal
(`bpc_1UWDW6QXwDT04lZZmPiB1gcP`, the account's default) got them from the first apply, which set
them before failing; OpenTofu doesn't see or change them. **A portal created without them** (a new
environment, or a replacement) **probably only allows cancel, card and receipts, not changing the
amount**: Stripe applies `default_allowed_updates` to the items listed in `products` ("When
empty, subscriptions are not updateable"). Once a provider release expands the field, put
`products` back (the limits `var.monthly` gives) and plan: it converges everywhere.

**Clearing the first apply's taint (dev, once).** The portal exists in Stripe but its state is
tainted, so every `tofu-apply.yml` run plans to deactivate it (it's the account's default) and
make another (`delete,create`) in wave 1, with no approval stop.

1. Run `tools/scripts/tf.sh stripe untaint module.stripe.stripe_billing_portal_configuration.donors`
   **before** merging the fix.
2. Then dispatch `tofu-apply.yml` and check that the stripe plan says "No changes".

`modules/stripe/tests/link-lifecycle.sh` checks both cases (untainted: no change; tainted:
`delete,create`). Nothing to clean up in Stripe: there is one portal configuration.

**Changing an amount** (the one-off minimum or starting amount, or the monthly unit) makes a new
price, since Stripe's prices can't change, and so a **new Payment Link**: a link's price can't be
swapped in place (`replace_triggered_by` in `modules/stripe`; tested offline by
`modules/stripe/tests/link-lifecycle.sh`). A new link needs a **new Buy Button** (owner step,
Dashboard), whose ID then goes into `web_donations`. The apply makes the new price and link first,
then deactivates the old link and archives the old price, so **the old button stops working at
that apply** until gcp applies the new ID. Either:

- do it in one sitting: once the stripe apply runs, make the new button, update `web_donations`
  and apply gcp straight away (the gap is those few minutes); or
- for no gap: before the run that plans the change, let OpenTofu forget the old ones so they stay
  live (`tools/scripts/tf.sh stripe state rm module.stripe.stripe_payment_link.one_off
module.stripe.stripe_price.one_off`, or the `monthly` pair). The apply then only creates the new
  price and link. Switch `web_donations` to the new button, apply gcp, then archive the old link
  and price in the Dashboard.

Anything deactivated or archived in the Dashboard (a link, a price, the product, the portal) is
drift: OpenTofu pins `active = true`, so the next plan turns it back on.

**Going live (not now).** A production environment gets its own root with `live = true` in the
module (it then refuses a sandbox key), a restricted **live** key in its own project's
`stripe-api-key`, buttons made in live mode and a `pk_live_` key in its `web_donations` (dev's
`web_donations` refuses `pk_live_`). Before that:
the privacy text, and Stripe's live-mode payment method and receipt settings, all needing human input; and
**a provider release that reads back the portal's `products`** (above), with `products` restored:
a new live portal would otherwise probably not let donors change the amount, which /donate's
"change or stop it at any time" and `apps/web/src/lib/config.ts`'s donor portal promise.

**Later: Gift Aid.** Either collect the Gift Aid
declaration in Stripe (a Payment Link custom field "I am a UK taxpayer…" plus
`billing_address_collection = "required"` for the home address HMRC needs, and claim from the
exported payments), or a service such as Swiftaid that collects and claims it. Not built.

## Axiom (logs)

Every log entry also goes to Axiom (`libs/logging/src/axiom.ts`): Joel's free
(Personal) account, organisation "He Is Real", edge deployment **EU Central 1 (AWS)**
(`eu-central-1.aws.edge.axiom.co`; the free plan offers no UK region), 30 days, one dataset per
environment: `heisreal-dev` (`live/dev/axiom`, below), later `heisreal-prod`. Google
keeps its own copy from stdout as before.

`modules/gcp` makes the empty secret container `axiom-ingest-token` (London only) and lets every
service account that writes logs read it (the log keys' readers: the APIs, web, cert-signer, the
result writer, housekeeping and the media worker). Each service and job gets `AXIOM_DATASET`,
`AXIOM_DOMAIN` and the secret's name `AXIOM_TOKEN_SECRET`, and reads the token at start-up
through libs/secrets. The media worker gets the same three from `tools/scripts/media-worker.sh`
and reads the token as media-worker. The token's value is never in code, state or plans: until a
version exists, each service writes one start-up warning and logs to stdout only.

| Task (owner: Joel)     | How                                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First setup: the token | apply `gcp` (the container and the reads). In Axiom, Settings → API tokens → an ingest-only token for `heisreal-dev`, then: `read -rsp 'Axiom token: ' k && printf %s "$k" \| gcloud secrets versions add axiom-ingest-token --project heisreal-dev --data-file=- && unset k` |
| Start sending          | services read the token when a copy starts: deploy a new revision (any image change), or wait for the next cold start                                                                                                                                                         |
| Rotate the token       | make a new ingest-only token, add it as a new version (same command), let new copies start, then delete the old token in Axiom                                                                                                                                                |

**The dataset (`live/dev/axiom`).** Axiom's own provider (`axiomhq/axiom`) manages the dataset
`heisreal-dev`: events, EU Central 1, 30 days. It was made by hand and adopted with an `import`
block. The organisation id is `he-is-real-uuwg` (not a secret); the provider needs none, since an
advanced token belongs to one organisation, and talks to `api.axiom.co` (only ingest and queries go
to the edge). The root also holds the dashboards (`dashboard-*.tf`, one file each, described in
`docs/runbooks/logs.md`, "Dashboards"); monitors and notifiers come later, once Joel has chosen what
to watch and who gets told.

**The token.** The provider runs with the advanced token `heisreal-terraform` (Axiom's "Terraform"
preset), read from Secret Manager (`axiom-terraform-token`, container from the bootstrap root,
London only, readable by tf-deployer only) through an `ephemeral` read, so it's in neither state
nor plans. CI masks it before any tofu step (`tf.sh axiom-mask`). PRs never plan axiom (tf-planner
can't read the token); `tofu-apply.yml` plans it on `main` in wave 1, beside gcp, bunny and stripe,
with the others, and `tofu-drift.yml` checks it weekly.
**API tokens are never managed here:** an `axiom_token` resource would put the token's value in
state, so every token is made by hand (the three tokens: `docs/tooling-and-accounts.md`, "Axiom").

| Task (owner: Joel)              | How                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First setup: the OpenTofu token | apply `bootstrap` (the secret container and tf-deployer's read). In Axiom, Settings → API tokens → New advanced token `heisreal-terraform`, preset "Terraform", then: `read -rsp 'Axiom token: ' k && printf %s "$k" \| gcloud secrets versions add axiom-terraform-token --project heisreal-dev --data-file=- && unset k` |
| First setup: adopt the dataset  | let `tofu-apply.yml` plan and apply `axiom` (or `tf.sh axiom apply`): the plan imports `heisreal-dev` and changes nothing else                                                                                                                                                                                             |
| Rotate the OpenTofu token       | make a new advanced token as above, add it as a new version (same command), then delete the old token in Axiom                                                                                                                                                                                                             |

## OpenRouter (the AI check)

OpenRouter is how the AI check reaches TypeSafe's Jev (Joel, 2027-01-01). `live/dev/openrouter`
(OpenRouter's own provider, `OpenRouterTeam/openrouter`, pinned exactly) makes, in Joel's OpenRouter
organisation:

| Object                           | What it does                                                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| workspace `dev`                  | everything dev's AI check uses; prompt logging, sharing with other tools and the data discount are off                                                       |
| budget                           | $2.50 a month for the whole workspace: £1.97 at £0.7868 to the dollar (30 December 2026), under the AI check's £2 cap on dev                                 |
| model policy, workspace default  | only `typesafe/jev-1.16-20261216`, only from TypeSafe, only through zero data retention endpoints. If no such endpoint is free, a request fails; no fallback |
| API key `ai-check-dev`           | the key the AI check calls Jev with, also capped at $2.50 a month                                                                                            |
| secret `openrouter-ai-check-key` | that key, in Secret Manager (London). No service may read it until the AI check's own change grants that                                                     |

**Zero data retention has one exception:** OpenRouter screens every request for child sexual abuse
material and may keep what it flags, for human review and legal reporting
([its page](https://openrouter.ai/docs/guides/features/zdr)).

**A new Jev release** isn't allowed until `allowed_models` names it: OpenRouter stores
`typesafe/jev-1.16` as the dated release, so the date is the pin.

**The keys.** The provider runs with the organisation's management key `heisreal-terraform`, read from
Secret Manager (`openrouter-management-key`, container from the bootstrap root, readable by tf-deployer
only) through an `ephemeral` read, so it's in neither state nor plans. It can't call models. CI masks it
first (`tf.sh openrouter-mask`). The `ai-check-dev` key is in the state and saved plans, the exception in
`infra/terraform/AGENTS.md`: OpenRouter gives a key's value only when it's made, and the provider keeps it.
Only developers and `tf-deployer` can read `dev/openrouter/` in the state bucket, `tf.sh` refuses the
commands that print it, and `ci.yml`'s required job checks that the provider still marks it sensitive.

| Task (owner: Joel)        | How                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rotate the management key | In OpenRouter, switched to the organisation, Settings → Management keys → Create New Key `heisreal-terraform` (whole organisation, Read/write), then: `read -rsp 'OpenRouter key: ' k && printf %s "$k" \| gcloud secrets versions add openrouter-management-key --project heisreal-dev --data-file=- && unset k`, then delete the old key in OpenRouter |
| Rotate the AI check's key | `tools/scripts/tf.sh openrouter apply -replace=openrouter_api_key.ai_check` makes a new key and a new secret version; a running service needs a new copy to read it                                                                                                                                                                                      |
| Add credit                | OpenRouter → the organisation's Credits page; without credit every call fails                                                                                                                                                                                                                                                                            |

## Cloudflare (worker shell and domain)

`live/dev/cloudflare` with `modules/cloudflare` (CWA-22, CWA-6 D; how the shell works:
[docs/runbooks/worker-os.md](../../docs/runbooks/worker-os.md), "Shell"). All on Cloudflare's
free Zero Trust plan (up to 50 users): £0. Ask the owner before anything that would leave the free
plan.

- **Per machine** with an `address` in its gcp line (`worker_identity.machines`, read through
  the gcp root's `worker_machines` output): a tunnel `worker-dev-<machine>` (Cloudflare makes its
  secret, so state never holds it), a private network route for `<address>/32`, and the
  Secret Manager secret `worker-tunnel-<machine>` (London) that the workers' shared identity
  `media-worker` may read (CWA-8p).
- **The token** goes from Cloudflare's API straight into that secret:
  `tools/scripts/worker-tunnel-token.sh`, run by `terraform_data.tunnel_token` when the tunnel
  or secret is made or replaced, as tf-deployer (gcloud). Nothing is printed. To write it again,
  `tf.sh cloudflare apply -replace='module.cloudflare.terraform_data.tunnel_token["<machine>"]'`.
- **Once for the account:** a one-time PIN login method; device enrolment allowed only to
  `shell_users` (the same people as gcp's `shell_signer.callers`); the Cloudflare One Client's
  default profile sends only `10.213.0.0/16` through Cloudflare; Cloudflare's TCP proxy on (it
  carries the client's traffic to the tunnels).
- **Machine addresses** are made up, one per machine, in `10.213.0.0/16`; the module refuses
  any other and two machines on one address.
- **Identity:** tf-deployer, like stripe and axiom; it reads the API token from Secret Manager
  `cloudflare-api-token` (ephemeral, never in state; the secret and the grant are bootstrap's,
  `modules/bootstrap/cloudflare.tf`). `tofu-apply.yml` plans and applies it after merge, in wave
  2 after gcp, with the token masked in its log (`tf.sh cloudflare-mask`); `tofu-drift.yml`
  checks it weekly. A developer can still plan it locally.
- If Cloudflare made the One-time PIN login method or the device enrolment application
  ("Warp Login App") itself when Zero Trust was turned on, the first apply fails with a
  duplicate: adopt it with an `import` block (ids from
  `cf zero-trust identity-providers list` and `cf zero-trust access applications list`).
- **The domain** `heisreal.today` (`domain.tf`): its zone, on the free plan, and every DNS record.
  Cloudflare answers for it only once the registrar uses the two name servers in the
  `domain_name_servers` output. The API token can't create a zone (403,
  `com.cloudflare.api.account.zone.create`, even with Zone: Edit), so Joel added it in the
  dashboard and `imports.tf` adopted it. Never remove `cloudflare_zone.domain` from the code: the
  next apply would delete the zone, and the website and email would stop.

**Joel's steps, once** (nothing here is paid):

1. Cloudflare dashboard → Zero Trust. Choose a team name (it becomes
   `<team name>.cloudflareaccess.com`; developers type it when they enrol the Cloudflare One
   Client), then the **Free** plan (£0, up to 50 users). Cloudflare may ask for a payment card
   even for the free plan; nothing is charged on it. Done for dev on 2026-12-10: account
   `bb383095f49cff24dfb72b166e58aa7c`, team `holy-pine-4dfd`, plan "Teams Free Base" (£0).
2. The He Is Real account → Manage Account → Account API Tokens → Create Token → Custom, named
   `heisreal-terraform`. An account token, not one under My Profile, so it keeps working whoever
   leaves. Account permissions on the He Is Real account only, all Edit (the dashboard may split
   Access into Apps, Policies, Identity Providers, Organizations and Groups): Cloudflare Tunnel;
   Zero Trust; Access: Apps and Policies; Access: Organizations, Identity Providers, and Groups.
   A second policy for the domain, scope All Domains, all Edit: Zone; DNS; Zone Settings (Joel,
   2026-12-30). No IP filter (tf-deployer runs from GitHub and developers' machines), no expiry.
   Done for dev on 2026-12-10 (Joel); bootstrap and the cloudflare root applied the same day.
3. Apply bootstrap (`TF_SH_IDENTITY=self`, as always), then add the token as the secret's first
   version without it touching the shell history:
   `read -rsp 'Cloudflare token: ' k && printf %s "$k" | gcloud secrets versions add cloudflare-api-token --project heisreal-dev --data-file=- && unset k`.
4. Install the Cloudflare One Client and enrol it
   ([docs/tooling-and-accounts.md](../../docs/tooling-and-accounts.md), "Cloudflare One Client").

## Where data lives

Joel's rule: data stays in the UK wherever possible, written explicitly in OpenTofu, never left to
a provider's default. Every Google Cloud resource we create names `europe-west2` (London).
Google enforces it for the whole organisation ([below](#organisation-settings-liveorg)); two
cheap checks in this repository catch a mistake earlier, at plan time, and also see Bunny (they
were the interim UK guard while the organisation settings were postponed, and stay).
**In dev they warn and never block; in any other environment (`org` included) they block.**

1. **Variables accept only the UK.** Every module variable that sets a place refuses anything
   other than London (or Bunny's `UK`), in every environment: a one-line config mistake, so a wrong
   value fails `tofu validate`, `tofu test` and every plan: `region` in `gcp`,
   `bootstrap` and `bunny` (`europe-west2`), bunny's `storage_region` (`UK`, Bunny's London), and
   `modules/org`'s `log_storage_location` (`europe-west2`) and `allowed_locations` (UK values only).
2. **Every plan is checked** (`tools/scripts/tf-location-check.sh`, run by `tf.sh <root> plan` for
   every root: PR plans, `tofu-apply.yml` before applying, the weekly drift job and local plans,
   bootstrap's included), for the root's environment, taken from its path (`live/<environment>/`)
   so it can't be forgotten. It reports a resource the plan creates or updates that has a `location`,
   `region` or `zone` (any case, at any depth; on Google resources also names built on them, such
   as Firestore's `location_id`, GKE's `node_locations` or a bucket's `data_locations`) other than
   `europe-west2`, `europe-west2-a/b/c` or `EUROPE-WEST2`, or one known only after apply (a
   container of locations too, such as a secret's replicas); a Spanner instance whose `config`
   isn't `regional-europe-west2`; a Pub/Sub topic whose
   `message_storage_policy.allowed_persistence_regions` isn't exactly `["europe-west2"]`; or a
   secret with automatic (global) replication, or one that may get it (known only after apply).
   Compute's zone and region links (`.../zones/europe-west2-a`) count as their last part. On
   Google resources, any other value known only after apply (a dynamic block, a computed object)
   is a finding when the provider's schema (`tofu providers schema -json`, which `tf.sh` reads
   for the root) has a location attribute anywhere inside it; without the schema, every unknown
   Google value is one. So a Cloud SQL instance must state its backup location. A few unknown
   values Google can only pick inside a location that is checked (GKE's node zones, Cloud SQL's
   zone) are listed in the script. Names that look like places but aren't (time zones, DNS zones, Cloud Storage paths such as
   `source_location`) are listed in the script. Exceptions are listed in the script, each with its
   reason: genuinely global types (IAM, service accounts, project services, the VPC network and
   firewall, the budget, Workload Identity, the log sink, quota settings), never checked; and
   Bunny's own region names (`UK` for images; `DE` only for Stream's storage zone, as London isn't possible; no
   replication). It prints only resource addresses, attribute paths and the offending locations,
   so it also runs on bunny's plans. **In dev** a finding is a `location-check: WARNING` line in
   the log and the job's step summary, and the plan or deploy goes on with tofu's own exit code.
   **Anywhere else** (prod at launch) it fails the plan (exit 1), so it never reaches an
   apply. Clerk (US) isn't in OpenTofu, so neither check sees it.

Tip: applying a saved plan (`tf.sh <root> plan -out=f`, then `tf.sh <root> apply f`) applies
exactly what was checked.

| Data                                                    | Where                                                               | Declared in                              |
| ------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------- |
| SurrealDB (GKE disk), backups, OpenTofu state, KMS keys | London                                                              | `gcp`, `bootstrap`                       |
| Cloud Run services and jobs, Artifact Registry images   | London                                                              | `gcp`                                    |
| Secrets (Secret Manager)                                | London only (user-managed replication)                              | `gcp`, `bootstrap`, `bunny`              |
| Our services' logs (`_Default` sink, 30 days)           | London (`default-europe-west2`)                                     | `modules/bootstrap/logging.tf`           |
| Who read secrets, stored files or used keys (30 days)   | London (`default-europe-west2`)                                     | `modules/bootstrap/audit.tf`             |
| Google's audit logs (`_Required`, 400 days)             | `global` in dev (can't move); new: London                           | `modules/org` (`live/org`)               |
| Images (Bunny storage)                                  | London                                                              | `bunny`                                  |
| Story videos and audio (Bunny Stream)                   | Frankfurt (Bunny's only choice)                                     | `bunny`                                  |
| Bunny's CDN caches                                      | EU + US edges (images), worldwide (video)                           | Bunny's defaults; revisit for production |
| The worker's sign-in (workload identity pool)           | `global` (IAM config only, no data)                                 | `gcp` (`worker_identity.tf`)             |
| Our services' logs, second copy (Axiom)                 | Frankfurt (EU Central 1, free plan)                                 | Axiom's dataset; `gcp` (`axiom_dataset`) |
| The AI check's requests (none sent yet)                 | Outside the UK: OpenRouter, then TypeSafe (US); zero data retention | `openrouter`                             |

**Logs.** Google creates each project's `_Default` and `_Required` log buckets in `global`,
and a bucket's location is fixed when it's created. So `bootstrap` adds a London bucket and points
the existing `_Default` sink at it (imported, filter unchanged, deletion refused). The old global
`_Default` bucket stays, empty after 30 days; Logs Explorer's project scope reads both.
**Dev's `_Required` bucket stays `global`**: Google can't move, delete or redirect it, so only
recreating the project would put it in London.

**Cloudflare** (the worker shell) has no place to choose: it carries a shell's bytes through its
nearest edge, encrypted end to end by ssh, and keeps no data of ours but the tunnels' names, their
routes and the developers' emails allowed to enrol. Each tunnel's token is kept in Secret Manager
in London.

### Organisation settings (`live/org`)

Joel turned these on on 2026-11-08 (decision doc "org setup and picture/video"), ending their
postponement (2026-10-30). The `live/org` root calls `modules/org`, which sets, for every
project in `heisreal.today` (so no other root may call it, and a prod bootstrap must not):

- **Default log location `europe-west2`**: new projects get their `_Default` and
  `_Required` buckets in London. Existing buckets keep theirs (dev's `_Required` stays `global`).
  The settings are imported, with the other two fields declared as they are (`_Default` sink on,
  no CMEK), because the provider rewrites all three.
- **`constraints/gcp.resourceLocations` = `in:gb-locations`** (Google's UK group: today
  `europe-west2` and its zones; Google adds new UK locations to it): creating a location-bound
  resource elsewhere fails. It checks new resources, including the VMs GKE creates when it scales,
  and some services check updates too. Existing resources keep running.
- **Who gets Google's notices** (`notice_emails`): security, suspension, technical, billing and legal
  notices about any project.
  Bootstrap turns on the Essential Contacts API these need, so apply `bootstrap` before `org`. To check that
  an inbox receives them, send it a test email from the console's Essential Contacts page.

**What it would refuse in dev today: nothing** (checked 2026-11-08, read-only, against the live
project and every module): the state and backup buckets, the KMS key ring, Artifact Registry
(`apps`, `apps-scratch` and the `dockerhub`/`ghcr` remote repositories), Cloud Run services and
jobs, Cloud Scheduler, the GKE Autopilot cluster (nodes in `europe-west2-a/b/c`) and its disk are
in London; every secret uses user-managed London replication (automatic, `global` replication
would be refused); the Pub/Sub topic stores messages only in `europe-west2`. Not location-bound,
so never refused: IAM, service accounts and custom roles, Workload Identity, the VPC network,
routes and firewall, Pub/Sub topics themselves, the monitoring dashboard, log-based metrics, the
budget and quota preferences. Dev's existing `global` log buckets aren't touched. CI creates
nothing location-bound outside OpenTofu (it pushes images to `apps` and runs Cloud Run jobs).
Cloud Build, Cloud Functions and Cloud SQL aren't enabled. Bunny and Clerk are outside Google
Cloud, so the policy doesn't see them (Bunny Stream stays in Frankfurt; Axiom's logs in Frankfurt; Clerk in the US).
Any new Google resource must name `europe-west2`: a resource that defaults to a multi-region
(`EU`, `US`, `global`) will now fail at apply instead of being created.

**Who applies it.** Only an organisation admin listed in `admins` in `live/org/main.tf` (today
Joel), locally with their own credentials: `tf.sh org` refuses any other identity, and CI only
validates it (no plan, no apply, no drift job: CI identities hold nothing at organisation level).
Its state is in dev's state bucket under `org/`, encrypted with `tofu-state`; the bucket's policy
(`modules/bootstrap/state.tf`) gives no CI identity any object under `org/`, so no CI run can read,
replace or lock it (developers keep `storage.admin`). An organisation admin
(`roles/resourcemanager.organizationAdmin`) can grant roles but can't read or set the log settings
or create custom roles, so `modules/org/access.tf` grants the admins, through OpenTofu:

| Organisation role                                          | Why                                                            |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| `roles/iam.organizationRoleAdmin`                          | create the custom role below, and read it on later plans       |
| `logSettingsAdmin` (custom: `logging.settings.get/update`) | read and set the default log location; no log entries or sinks |
| `roles/orgpolicy.policyAdmin` (granted by hand, imported)  | set the location policy (custom roles can't hold that)         |

**First apply: step 0, then three steps**, each after the previous one's grants have spread (give
it a minute; a 403 on the next plan means wait and plan again). Read every plan before applying it.
Step 0 applies bootstrap (locally, as always) so the state bucket closes `org/` to CI before any
org state exists; its plan updates only the bucket's IAM policy:

```bash
# 0. Close org/ in the state bucket to CI (skip if bootstrap plans no changes).
tools/scripts/tf.sh bootstrap plan -out=bootstrap.tfplan
tools/scripts/tf.sh bootstrap apply bootstrap.tfplan
tools/scripts/tf.sh org init
# 1. You may create organisation custom roles.
tools/scripts/tf.sh org plan -target=module.org.google_organization_iam_member.role_admin -out=org1.tfplan
tools/scripts/tf.sh org apply org1.tfplan
# 2. The logSettingsAdmin role, granted to you.
tools/scripts/tf.sh org plan -target=module.org.google_organization_iam_member.log_settings_admin -out=org2.tfplan
tools/scripts/tf.sh org apply org2.tfplan
# 3. Everything: imports the log settings and your policyAdmin grant, sets the log location,
#    then the location policy.
tools/scripts/tf.sh org plan -out=org3.tfplan
tools/scripts/tf.sh org apply org3.tfplan
```

(Plan files are written in `live/dev/bootstrap` and `live/org` and git-ignored; delete them
afterwards.) Step 3's plan fails with `logging.settings.get` denied until step 2 is applied: that's expected. After the
first apply, `tf.sh org plan` works in one go. Undoing it: setting `allowed_locations` can only
narrow to UK values (the variable refuses others); removing the policy needs a change to this
module and Joel's decision.

## Cost guardrails

- **Budget:** £15/month, alert emails at £3, £7.50 and £15 to `budget_alert_email` and the
  project's owners. **No automatic stop**: billing is never
  unlinked and nothing is scaled down for you. If spend runs away, stop SurrealDB (above) and look
  at the billing report. (The automatic stop was dropped on 2026-10-05: it needed an org-policy
  exception because of the org's domain-restricted sharing.)
- **Scale caps:** ResourceQuotas on the `database` and `external-secrets` namespaces, Cloud Run
  `max_instance_count = 2`, SurrealDB replicas validated to 0 or 1.

## Bootstrapping a new environment (e.g. prod)

`tf.sh` only knows the dev roots (`live/dev/<root>`), so these steps call `tofu -chdir=…` directly
with your own credentials. Set `R=infra/terraform/live/prod` first.

0. Check the organisation settings are applied (`tf.sh org plan` shows no changes;
   [Organisation settings](#organisation-settings-liveorg)): a project's audit-log bucket takes
   the organisation's default location when the project is created and never moves. Don't copy
   `live/org`: there is one per organisation.
1. Copy `live/dev` to `live/prod` and change names/IDs, **without `encryption.tf`** (the keys don't
   exist yet). Let `google_project` **create** the project with `auto_create_network = false`
   (dev's was made by hand, so its open-by-default network had to be imported and destroyed).
2. First apply of `bootstrap` with local state: `mv $R/bootstrap/backend.tf $R/bootstrap/backend.tf.first-run`,
   then `tofu -chdir=$R/bootstrap init` and `tofu -chdir=$R/bootstrap apply` (this creates the
   bucket, the KMS keys and the CI identities).
3. Move the state into the new bucket: `mv $R/bootstrap/backend.tf.first-run $R/bootstrap/backend.tf`,
   then `tofu -chdir=$R/bootstrap init -migrate-state`.
4. Add `encryption.tf` with an `unencrypted` fallback (`state` and `plan` blocks with
   `fallback { method = method.unencrypted.migration }`), then
   `tofu -chdir=$R/bootstrap apply -refresh-only` writes the state encrypted. Check that
   `gcloud storage cat …/default.tfstate | jq 'keys'` shows `encrypted_data`, then remove the
   fallback and set `enforced = true`.
5. Apply `gcp` (services start on Google's placeholder image until `apps` has a build), then
   `cluster`, each with `encryption.tf` enforced from the start (a new state is written encrypted).
6. Before using `tf.sh` or CI for prod, teach `tf.sh` an environment (it is dev-only today) and add
   prod gates and environments.

## Lessons learned

- **`apply -refresh-only` can fail where `state pull`/`state push` won't.** Encrypting the images
  state (2026-10-22) failed with refresh-only because its data sources look up snapshot images
  for the current build hashes, which didn't exist; `state pull | state push` (same lineage, serial
  +1) rewrote it encrypted instead. Only for states without sensitive values (never bunny).
- **Budgets need a quota project.** Only the budget resource uses the `google.billing` provider
  alias; using it everywhere fails on a fresh project whose APIs aren't enabled yet.
- **The Cloud Quotas API needs a quota project with user credentials.** Applying `bootstrap`
  locally (the SSD quota request, `modules/bootstrap/quota.tf`) fails with 403 unless you
  `export GOOGLE_BILLING_PROJECT=heisreal-dev USER_PROJECT_OVERRIDE=true` first.
- **Autopilot nodes have 100 GB SSD boot disks.** With GKE's system node, a second spot node
  exceeds the default 300 GB regional `SSD_TOTAL_GB` quota. Our request for 600 GB was denied on
  the free trial, so our spot Pods share one node in europe-west2-c until it's granted
  ([#35](https://github.com/He-Is-Real/monorepo/issues/35)).
- **The org enforces domain-restricted sharing.** Only `heisreal.today` identities can be granted
  roles: no `allUsers`, no outside service accounts without an org-policy exception.
- **New buckets let every project Viewer read objects** (default `projectViewer` bindings). Our
  buckets use authoritative IAM policies instead, so the read-only planner can't read backups.
- **The Docker provider can't re-read builds** from Docker's containerd image store, so the
  `images` root uses the Docker CLI through `local-exec`, pinned to the current Docker context.
- **Cloud Run reaches SurrealDB by name** (`surrealdb.database.svc.cluster.heisreal-dev.internal`)
  through GKE's additive VPC-scope DNS, which can only be enabled when an Autopilot cluster is
  created.

## Looking at the cluster (read-only)

The control plane has no public IP; it's reached through an IAM-protected DNS endpoint:

```bash
gcloud container clusters get-credentials heisreal-dev --region europe-west2 --dns-endpoint
# needs gke-gcloud-auth-plugin, and switches your kubectl context
# (back with: kubectl config use-context kind-heisreal)
```
