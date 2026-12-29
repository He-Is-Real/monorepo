#!/usr/bin/env bash
# Renders every overlay and checks the result against the Kubernetes schemas
# (CRDs from the datreeio catalog). Run through Nx so it is cached and only
# runs when these manifests change:
#
#   pnpm nx validate surrealdb-k8s
#
# When a schema can't be downloaded, it checks again for up to 5 minutes in all.
# A wrong manifest or an unknown kind fails at once.
#
# Needs kubectl and kubeconform (mise.toml pins kubeconform; `mise install`).
set -euo pipefail
cd "$(dirname "$0")/.."
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
limit=300 # seconds, from the start of the script (SECONDS)

check() {
  local overlay left
  for overlay in base overlays/local overlays/gke overlays/gke-dev; do
    left=$((limit - SECONDS))
    if [ "$left" -lt 1 ]; then return 124; fi
    kubectl kustomize "$overlay" | timeout "$((left < 60 ? left : 60))" kubeconform -strict -summary \
      -schema-location default \
      -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' ||
      return
  done
}

# Whether the check that ended with $1 failed only for want of a schema: over its time (124), or
# kubeconform's own words for a failed download with no fault found in a manifest beside it.
only_download() {
  if grep -qE 'Invalid: [1-9]|could not find schema' "$log"; then return 1; fi
  [ "$1" = 124 ] ||
    grep -qE 'failed downloading schema|error while downloading schema|failed parsing schema' "$log"
}

for wait in 10 20 40 80 100 last; do
  status=0
  check | tee "$log" || status=$?
  if [ "$status" = 0 ]; then exit 0; fi
  if ! only_download "$status" || [ "$wait" = last ] || [ $((SECONDS + wait)) -ge "$limit" ]; then
    exit "$status"
  fi
  echo "A schema could not be downloaded: checking again in $wait seconds."
  sleep "$wait"
done
