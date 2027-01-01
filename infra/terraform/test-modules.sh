#!/usr/bin/env bash
# `tofu test` for every module with *.tftest.hcl files (Nx: terraform:test, run by ci.yml's
# required job). Offline apart from downloading the locked providers: the tests use mock
# providers or plan-only runs, with no cloud credentials.
#   db-migration, db-identity: the migrate Job's and the identity config's names change iff
#     their content does.
#   bunny-state-guard: nothing Bunny is public (the bunny root's pre-plan check).
#   cluster: the dev-seed login is refused outside dev.
#   bunny: Bunny token auth is on and only the named service accounts may read the two token
#     auth keys; only api-user may read the two upload keys (M2), and only housekeeping
#     the Stream library key alone; only api-user and media-worker the read-only key (media ready);
#     caption files are never cached.
#   gcp: api-public-read gets the BUNNY_* settings only when api_public_read_media is set,
#     web_site_url is an https origin, and api-user/api-admin get their own identity, database
#     login, Clerk settings and web's origins; the housekeeping Job and its Scheduler trigger are
#     in London, each with its own identity, the trigger allowed to start that Job only; media
#     ready's job topics (media-jobs, transcribe-jobs) keep messages in London and have no dead
#     letters, the worker's two subscriptions never expire, only the worker may call the result writer and it reads no database password.
#     The worker's own identity: only allowed machine names get a Google token, each may act
#     as media-worker only, only cert-signer and worker-enrol may sign with the authority's KMS key,
#     only the worker may call cert-signer, worker-enrol is open but enrols only machines listed
#     with their key; only those two may use the private London records bucket.
#     The staff test accounts' addresses exist in dev only, read by dev-seed and ci-dev-tester alone.
#     The AI check's private files are in a private London bucket that only dev-seed reads, and
#     ci-dev-seeder starts that Job alone, without overrides.
#     The worker shell: only shell-signer may sign with the London shell-ca key, and only the
#     listed callers may call shell-signer.
#   bootstrap: the _Default sink writes to the London log bucket with Google's filter; the
#     posture scan reads settings only, and only it may add to its private results bucket.
#     OS Login is on without replacing the project's other metadata; only Google's own two
#     default service accounts can be disabled or enabled, and a missing one is never made.
#     Reads of secrets and stored files and uses of KMS keys are recorded, for every identity.
#   org: only London locations are allowed, new projects' logs start in London,
#     its admins get only the log settings permissions they need, and Google's notices
#     go to the listed heisreal.today inboxes.
#   stripe: what donors can give and that dev refuses a live key; then, with the real
#     provider planning offline against a written state (stripe/tests/link-lifecycle.sh), that
#     a new price replaces its Payment Link, that anything deactivated in the Dashboard is drift,
#     and that the donor portal offers the monthly price, added in place where it's missing.
set -euo pipefail
cd "$(dirname "$0")/modules"
for tests in */tests; do
  module="${tests%/tests}"
  compgen -G "$tests/*.tftest.hcl" > /dev/null || continue
  echo "::group::$module"
  # The providers dev runs: a module named like a root (bunny, cluster, gcp) is tested with that
  # root's lock file (providers it lacks are added at their newest), not the registry's newest.
  root_lock="../live/dev/$module/.terraform.lock.hcl"
  [ "$module" != org ] || root_lock=../live/org/.terraform.lock.hcl
  if [ -f "$root_lock" ]; then cp "$root_lock" "$module/.terraform.lock.hcl"; fi
  tofu -chdir="$module" init -backend=false -input=false > /dev/null
  tofu -chdir="$module" test
  echo "::endgroup::"
done
# Needs python3 and jq, both on GitHub's runners.
echo "::group::stripe link lifecycle"
stripe/tests/link-lifecycle.sh
echo "::endgroup::"
