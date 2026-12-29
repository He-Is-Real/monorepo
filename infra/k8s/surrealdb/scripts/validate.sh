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
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
limit=300 # seconds, from the start of the script (SECONDS)

overlays=(base overlays/local overlays/gke overlays/gke-dev)
for overlay in "${overlays[@]}"; do
  kubectl kustomize "$overlay" > "$work/${overlay//\//-}.yaml"
done

check() {
  local overlay left
  for overlay in "${overlays[@]}"; do
    left=$((limit - SECONDS))
    if [ "$left" -lt 1 ]; then return 124; fi
    timeout "$left" kubeconform -strict -summary \
      -schema-location default \
      -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' \
      < "$work/${overlay//\//-}.yaml" || return
  done
}

# Whether every resource the check reports (a "stdin - " line) is a failed download, in
# kubeconform's own words.
only_download() {
  awk '
    /^stdin - .* is invalid/ { other = 1; next }
    /^stdin - .*failed validation: (failed downloading|error while downloading|failed parsing) schema/ { download = 1; next }
    /^stdin - / { other = 1 }
    END { exit other || !download }' "$work/log"
}

for wait in 10 20 40 80 100 last; do
  status=0
  check | tee "$work/log" || status=$?
  if [ "$status" = 0 ]; then exit 0; fi
  if ! only_download || [ "$wait" = last ] || [ $((SECONDS + wait)) -ge "$limit" ]; then
    exit "$status"
  fi
  echo "A schema could not be downloaded: checking again in $wait seconds."
  sleep "$wait"
done
