# infra/terraform (OpenTofu)

Rules for every cloud change. The root `AGENTS.md` still applies. How the roots are laid out and run is
in `README.md` beside this file.

## Every cloud change goes through OpenTofu

- All cloud deployments and modifications, proofs of concept included, go through OpenTofu in
  `infra/terraform` (never Terraform). Run it with `tools/scripts/tf.sh <root> …`; locally it acts as the
  root's CI identity, and `TF_SH_IDENTITY=self` uses yours.
- Never change the cloud by console clicks, `gcloud … create/update`, or `kubectl apply` against GKE.
  Adopt anything made by hand with `import` blocks. Read-only commands are fine.
- Two exceptions: the Clerk instance's settings (`infra/clerk/dev.json`, applied with
  `infra/clerk/clerk-config.mjs`), and recovering a KMS key version (`README.md`, "Break-glass").

## Plans and applies

- Any agent may run `tools/scripts/tf.sh <root> plan` (and `plan-summary`, `location-check`) locally
  without asking the owner. A plan changes no cloud resource; it only takes the state lock while it runs
  and writes a plan file.
- Test on dev, don't wait on the pipeline. While building, run `tf.sh <root> plan` locally and apply
  your branch to dev with `tf.sh <root> apply` (read the plan first) to see it work, instead of a
  ten-minute pipeline round trip per try. One branch on dev at a time, rebased on main first; when you
  drop the branch, apply main again so dev matches main. No approval is needed for dev.
- After merge, `tofu-apply.yml` applies main to dev on its own (it applies the plan it saved, or
  plans again at the same commit if your local apply made that plan stale, signing in only as
  `heisreal-dev` identities). `bootstrap` is applied locally only.
- An apply to production needs one manual approval from a person (a developer). Outside dev, `tf-deployer` and `tf-bunny` reach
  `tofu-apply.yml` only in the `production` GitHub environment
  (`modules/bootstrap/production_approval.cel.tftpl`), which must require a reviewer. Never weaken that
  gate or the `cluster-plan` one; the `cluster-plan` gate keeps pull-request code from cloud credentials
  until someone approves it.

## State and secrets

- State and saved plans are encrypted with Cloud KMS (`tofu-state`; `tofu-bunny` for bunny). Never
  disable or destroy those keys or their versions, and never revert bootstrap wholesale.
- State never holds secrets: write-only attributes for values, `ephemeral` for tokens. Two approved
  exceptions; do not extend them to other resources or roots:
  - The `bunny` root's state holds the Bunny provider's computed keys. Only developers and `tf-bunny` can
    read or decrypt it; CI gets `tf-bunny` only on `main` (`tofu-apply.yml`, `tofu-drift.yml`), never in
    PRs; and the root refuses to plan if anything Bunny is public.
  - The `openrouter` root's state and saved plans hold the API keys OpenRouter makes for our services
    (Joel, 2027-01-01), never the management key. Only developers and `tf-deployer` (CI on `main`) can
    read them; the planners, which run PR code, can't (`modules/bootstrap/state.tf`).

## Public CI logs

- Bunny jobs mask the Bunny keys and publish only `tf.sh … plan-summary`; raw output goes to
  `gs://heisreal-dev-tfstate/dev/bunny/logs/`.
- Never set `TF_LOG` or step debug for tofu (`tf.sh` refuses), because the logs are public.
