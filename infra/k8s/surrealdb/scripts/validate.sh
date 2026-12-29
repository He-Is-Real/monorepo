#!/usr/bin/env bash
# Renders every overlay and checks the result against the Kubernetes schemas
# (CRDs from the datreeio catalog). Run through Nx so it is cached and only
# runs when these manifests change:
#
#   pnpm nx validate surrealdb-k8s
#
# Downloaded schemas are kept in ~/.cache/kubeconform, which CI caches too, so
# the check also works while their site is down. When it fails on kept schemas,
# which may be old, it runs once more with new downloads, and that result counts.
#
# Needs kubectl and kubeconform (mise.toml pins kubeconform; `mise install`).
set -euo pipefail
cd "$(dirname "$0")/.."

# kubeconform keeps the schemas it finds but not its "no such schema" answers, so
# each kind must be found at the first place asked, or it needs the network every
# time. Hence one location that picks the place: our CRDs' group from the catalog,
# the rest from kubeconform's default. The catalog alone comes second, for a CRD
# group not named here yet: add the group to the `if`.
crds='datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}'
default='yannh/kubernetes-json-schema/master/{{.NormalizedKubernetesVersion}}-standalone{{.StrictSuffix}}/{{.ResourceKind}}{{.KindSuffix}}'
site='https://raw.githubusercontent.com'

check() { # check <schema folder>
  local overlay
  for overlay in base overlays/local overlays/gke overlays/gke-dev; do
    kubectl kustomize "$overlay" | kubeconform -strict -summary -cache "$1" \
      -schema-location "$site/{{if eq .Group \"external-secrets.io\"}}$crds{{else}}$default{{end}}.json" \
      -schema-location "$site/$crds.json" || return 1
  done
}

kept="$HOME/.cache/kubeconform"
if [ -d "$kept" ]; then
  if check "$kept"; then exit 0; fi
  echo "Failed with the schemas in $kept: checking again with new ones."
fi
mkdir -p "$HOME/.cache"
new="$(mktemp -d "$HOME/.cache/kubeconform.XXXXXX")"
trap 'rm -rf "$new"' EXIT
check "$new"
rm -rf "$kept"
mv "$new" "$kept"
