#!/usr/bin/env bash
# Which OpenTofu roots a change touches, for PR plans only (tofu-plan.yml). tofu-apply.yml never
# selects: it plans every root on every run. Tests: tests/tf-roots.test.mjs.
#
#   tools/scripts/tf-roots.sh changed <base> <head>
#
# Prints one root per line in plan order (gcp images cluster bunny stripe axiom openrouter cloudflare), then
# bootstrap and org (notices only: they are planned and applied locally). bunny, stripe, axiom,
# openrouter and cloudflare are notices too: PRs never plan them (tofu-plan.yml). Runs `git diff <base>...<head>` in the current
# repository, so both commits must be fetched.
# Exit codes: 64 usage, otherwise git's.
set -euo pipefail

if [ $# -ne 3 ] || [ "$1" != changed ]; then
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
fi

files="$(git diff --name-only "$2...$3")"

declare -A selected=()
tf=infra/terraform
while IFS= read -r file; do
  case "$file" in
  "$tf"/live/dev/gcp/* | "$tf"/modules/gcp/*) selected[gcp]=1 ;;
  # Clerk's public key: SurrealDB (cluster) and, through a link, api-user/api-admin (gcp) pin it.
  # gcp selects cluster below.
  "$tf"/live/dev/cluster/clerk.auto.tfvars) selected[gcp]=1 ;;
  "$tf"/live/dev/cluster/* | "$tf"/modules/cluster/* | "$tf"/modules/db-migration/* | \
    "$tf"/modules/db-identity/* | infra/k8s/surrealdb/* | libs/database/schema/*)
    selected[cluster]=1
    ;;
  "$tf"/live/dev/bunny/* | "$tf"/modules/bunny/* | "$tf"/modules/bunny-state-guard/*) selected[bunny]=1 ;;
  "$tf"/live/dev/stripe/* | "$tf"/modules/stripe/*) selected[stripe]=1 ;;
  "$tf"/live/dev/axiom/*) selected[axiom]=1 ;;
  "$tf"/live/dev/openrouter/*) selected[openrouter]=1 ;;
  "$tf"/live/dev/cloudflare/* | "$tf"/modules/cloudflare/* | tools/scripts/worker-tunnel-token.sh) selected[cloudflare]=1 ;;
  "$tf"/live/dev/images/* | tools/scripts/image-tag.sh | tools/scripts/image-services.*) selected[images]=1 ;;
  "$tf"/live/dev/bootstrap/* | "$tf"/modules/bootstrap/*) selected[bootstrap]=1 ;;
  "$tf"/live/org/* | "$tf"/modules/org/*) selected[org]=1 ;;
  tools/scripts/tf*.sh | .github/actions/tofu/* | .github/workflows/tofu-*.yml | mise.toml)
    selected[gcp]=1 selected[cluster]=1 selected[bunny]=1 selected[stripe]=1 selected[axiom]=1 selected[openrouter]=1 selected[cloudflare]=1
    ;;
  esac
done <<< "$files"

# cluster reads gcp's outputs, so a gcp change can change the cluster plan.
[ -z "${selected[gcp]:-}" ] || selected[cluster]=1

for root in gcp images cluster bunny stripe axiom openrouter cloudflare bootstrap org; do
  [ -z "${selected[$root]:-}" ] || echo "$root"
done
