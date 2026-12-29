#!/usr/bin/env bash
# What a change means for the worker machines' images (.github/workflows/worker-os.yml), so that
# they are built only when something in them changed.
#
#   tools/scripts/worker-os-changed.sh <base commit> <head commit>
#
# Prints two lines for $GITHUB_OUTPUT, and says why on stderr:
#   worker=true|false   the worker image changed
#   build=true|false    the worker image or the operating system changed
#
# Files of the worker, the agent or the operating system count as soon as they change. The lockfile,
# the workspace's settings and the libraries are shared with every app, so for those it makes what
# the images copy (the worker's JavaScript, its installed packages, the certificate agent) at both
# commits and compares the files. `nx affected` is no use here: a lockfile that loses any package
# marks every project.
#
# A change to none of the files the workflow watches builds nothing. On a push to main the workflow
# starts only for those (on.push.paths); on a pull request it always starts, so that its check
# "worker-os" reports on every pull request, and this is what keeps the rest cheap.
#
# When it can't tell (no usable base, a commit that doesn't build), both are true. Needs pnpm and
# npx; works in a temp folder, so your checkout is not touched.
set -euo pipefail

[ $# -eq 2 ] || { echo "usage: worker-os-changed.sh <base commit> <head commit>" >&2; exit 2; }
# As commit ids: "HEAD" would name another commit inside the temp folder below.
base="$(git rev-parse --verify --quiet "$1^{commit}")" || base=""
head="$(git rev-parse --verify --quiet "$2^{commit}")" || { echo "worker-os-changed: no commit '$2'" >&2; exit 2; }

answer() { # <worker> <build> <why>
  echo "worker-os-changed: $3" >&2
  printf 'worker=%s\nbuild=%s\n' "$1" "$2"
  exit 0
}

{ [ -n "$base" ] && git merge-base --is-ancestor "$base" "$head"; } ||
  answer true true "no usable base commit ('$1'), so everything is built"
# The same list as on.push.paths in .github/workflows/worker-os.yml, in the same order
# (tools/scripts/tests/workflows.test.mjs keeps them the same).
watched=(
  'infra/worker-os/**'
  'apps/worker-agent/**'
  'apps/media-worker/**'
  'libs/worker-identity/**'
  'libs/logging/**'
  'libs/contracts/**'
  'libs/secrets/**'
  'pnpm-lock.yaml'
  'pnpm-workspace.yaml'
  'package.json'
  'nx.json'
  '.nvmrc'
  'tsconfig.base.json'
  'tools/scripts/worker-disk.sh'
  'tools/scripts/worker-bound-images.sh'
  'tools/scripts/worker-bound-image-check.sh'
  'tools/scripts/worker-os-changed.sh'
  '.github/workflows/worker-os.yml'
)
git diff --quiet --no-renames "$base" "$head" -- "${watched[@]/#/:(glob)}" &&
  answer false false "none of the files the workflow watches changed"
# -z: without it git quotes a name with an accent, and no pattern below would match it.
files="$(git diff -z --name-only --no-renames "$base" "$head" | tr '\0' '\n')"
touched() { grep -Eq "$1" <<<"$files"; }

if touched '^(apps/media-worker/|\.nvmrc$|\.github/workflows/worker-os\.yml$)'; then
  answer true true "the worker's own files, Node's version or the workflow changed"
fi
system=false
if touched '^(infra/worker-os/|apps/worker-agent/|tools/scripts/worker-(disk|bound-images|bound-image-check)\.sh$)'; then
  system=true
fi
if ! touched '^(libs/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|package\.json$|nx\.json$|tsconfig\.base\.json$)'; then
  answer false "$system" "no shared file changed; the operating system's own files: $system"
fi

tmp="$(mktemp -d)"
# shellcheck disable=SC2329 # run by the trap
cleanup() {
  git worktree remove --force "$tmp/src" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# The pnpm that installs the worker's packages in its image, not the workspace's own.
pnpm_in_image="$(git show "$head:apps/media-worker/image/Containerfile" | grep -oE 'pnpm@[0-9.]+' | head -n 1)" ||
  answer true true "no pnpm version in the worker's Containerfile, so everything is built"

# Makes at commit $1 what the images copy, and lists each file with its sum in $tmp/$2.worker and
# $tmp/$2.agent. Both commits are made in the same folder, so a path in the output can't differ.
list() {
  local dist="$tmp/src/apps/media-worker/dist" cpu
  git -C "$tmp/src" checkout -q --detach "$1" &&
    (cd "$tmp/src" && pnpm install --frozen-lockfile &&
      NX_DAEMON=false pnpm nx run-many -t prune image-file -p media-worker worker-agent --skip-nx-cache --output-style=static) >&2 &&
    sha256sum <"$tmp/src/infra/worker-os/agent/agent.js" >"$tmp/$2.agent" || return 1
  # Each processor by itself: together, a package that moves from one to the other looks the same.
  for cpu in x64 arm64; do
    packages "$dist" "$cpu" || return 1
  done >"$tmp/$2.worker"
}

# Prints the sums of the built JavaScript in $1 and of the packages installed for processor $2, as
# apps/media-worker/image/Containerfile installs them.
packages() {
  local app="$tmp/app"
  rm -rf "$app" && mkdir "$app" &&
    cp -R "$1"/*.js "$1"/package.json "$1"/pnpm-lock.yaml "$1"/pnpm-workspace.yaml \
      "$1"/workspace_modules "$app" &&
    (cd "$app" && npx --yes "$pnpm_in_image" install --prod --frozen-lockfile --ignore-scripts \
      --config.node-linker=hoisted --os=linux --cpu="$2" --libc=glibc) >&2 &&
    # Not what the image runs: the lockfile lists more than is installed, and pnpm's own notes hold
    # the time.
    rm -rf "$app"/package.json "$app"/pnpm-lock.yaml "$app"/pnpm-workspace.yaml \
      "$app"/node_modules/.modules.yaml "$app"/node_modules/.pnpm* &&
    # Webpack puts our own libraries inside the worker's JavaScript, so their copies (API
    # descriptions, tests) are not read. If the JavaScript passes a library's name to any function
    # but getTracer, which only labels traces, it may load one, and they count.
    { grep -Eoh "[[:alnum:]_$.]*\([[:space:]]*['\"]@heisreal/" "$app"/*.js |
      grep -Ev '(^|\.)getTracer\(' >/dev/null ||
      rm -rf "$app"/workspace_modules "$app"/node_modules/@heisreal; } &&
    (cd "$app" && find -L . -type f -exec sha256sum {} + | sort -k2 | sed "s/\$/ ($2)/")
}

git worktree add -q --detach "$tmp/src" "$base" >&2
if ! { list "$base" before && list "$head" after; }; then
  answer true true "could not make the files to compare, so everything is built"
fi

if ! diff "$tmp/before.worker" "$tmp/after.worker" >"$tmp/diff"; then
  sed -n 's/^[<>] [0-9a-f]*  //p' "$tmp/diff" | sort -u | sed -n '1,20p' >&2
  answer true true "the worker's files above changed (the first 20)"
fi
cmp -s "$tmp/before.agent" "$tmp/after.agent" ||
  answer false true "the certificate agent changed"
answer false "$system" "a shared file changed, but nothing the images copy; the operating system's own files: $system"
