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
# Files that go into an image as they are, or make it, count as soon as they change. The lockfile,
# the workspace settings and the libraries are shared with every app, so for those it makes what the
# images copy (the worker's JavaScript, its installed packages, the certificate agent) at both
# commits and compares the files. `nx affected` is no use here: a lockfile that loses any package
# marks every project.
#
# When it can't tell (no usable base, a commit that doesn't build), both are true. Needs pnpm; works
# in a temp folder, so your checkout is not touched.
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
files="$(git diff --name-only --no-renames "$base" "$head")"
touched() { grep -Eq "$1" <<<"$files"; }

if touched '^(apps/media-worker/|\.github/workflows/worker-os\.yml$)'; then
  answer true true "the worker's own files or the workflow changed"
fi
system=false
if touched '^(infra/worker-os/|apps/worker-agent/|tools/scripts/worker-(disk|bound-images|bound-image-check)\.sh$)'; then
  system=true
fi
if ! touched '^(libs/|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|tsconfig\.base\.json$)'; then
  answer false "$system" "no shared file changed; the operating system's own files: $system"
fi

tmp="$(mktemp -d)"
cleanup() {
  git worktree remove --force "$tmp/src" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# Makes at commit $1 what the images copy, and lists each file with its sum in $tmp/$2.worker and
# $tmp/$2.agent. Both commits are made in the same folder, so a path in the output can't differ. The
# packages are installed as apps/media-worker/image/Containerfile does, for both processors.
list() {
  local app="$tmp/app" dist="$tmp/src/apps/media-worker/dist"
  rm -rf "$app" && mkdir "$app" &&
    git -C "$tmp/src" checkout -q --detach "$1" &&
    (cd "$tmp/src" && pnpm install --frozen-lockfile &&
      NX_DAEMON=false pnpm nx run-many -t prune image-file -p media-worker worker-agent --skip-nx-cache --output-style=static) >&2 &&
    cp -r "$dist"/*.js "$dist"/package.json "$dist"/pnpm-lock.yaml "$dist"/pnpm-workspace.yaml \
      "$dist"/workspace_modules "$app" &&
    (cd "$app" && pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted \
      --os=linux --cpu=x64 --cpu=arm64 --libc=glibc) >&2 &&
    # Not what the image runs: the lockfile lists more than is installed, and pnpm's own notes hold
    # the time.
    rm -rf "$app"/package.json "$app"/pnpm-lock.yaml "$app"/pnpm-workspace.yaml \
      "$app"/node_modules/.modules.yaml "$app"/node_modules/.pnpm* &&
    # Webpack puts our own libraries inside the worker's JavaScript, so their copies (API
    # descriptions, tests) are not read. If the JavaScript ever loads one, they count.
    { grep -Eq "(require|import)\(['\"]@heisreal/" "$app"/*.js ||
      rm -rf "$app"/workspace_modules "$app"/node_modules/@heisreal; } &&
    (cd "$app" && find -L . -type f -exec sha256sum {} + | sort -k2) >"$tmp/$2.worker" &&
    sha256sum <"$tmp/src/infra/worker-os/agent/agent.js" >"$tmp/$2.agent"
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
