#!/usr/bin/env bash
# Renders every overlay and checks the result against the Kubernetes schemas
# (CRDs from the datreeio catalog). Run through Nx so it is cached and only
# runs when these manifests change:
#
#   pnpm nx validate surrealdb-k8s
#
# When a schema can't be downloaded, it checks again, up to 5 more times over
# about 5 minutes. A wrong manifest or an unknown kind fails at once.
#
# Needs kubectl and kubeconform (mise.toml pins kubeconform; `mise install`).
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/schemas" # this run's downloads, so another try asks only for what is missing

check() {
  local overlay
  for overlay in base overlays/local overlays/gke overlays/gke-dev; do
    kubectl kustomize "$overlay" | timeout 60 kubeconform -strict -summary -cache "$work/schemas" \
      -schema-location default \
      -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' ||
      return
  done
}

for wait in 10 20 40 80 150 last; do
  status=0
  check | tee "$work/log" || status=$?
  if [ "$status" = 0 ]; then exit 0; fi
  # 124: over the 60 seconds. The messages are kubeconform's own.
  if [ "$wait" = last ] || { [ "$status" != 124 ] &&
    ! grep -qE 'failed downloading schema|error while downloading schema|failed parsing schema' "$work/log"; }; then
    exit "$status"
  fi
  echo "A schema could not be downloaded: checking again in $wait seconds."
  sleep "$wait"
done
