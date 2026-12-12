#!/usr/bin/env bash
# Chromium's system packages for the e2e shards (ci.yml), from a folder of .deb files that
# GitHub's Actions cache keeps, so a run doesn't fetch ~36 MB from Ubuntu's mirror (CIT1 B,
# project/context/research/ci-timing.html: one shard spent 11 minutes on a 53 kB/s mirror).
#
#   tools/scripts/playwright-deps.sh <dir>
#
#   dir   the cached .deb files: restored before this runs (a hit), or empty (a miss).
#
# A hit installs every .deb in <dir> without the network (apt sees no repository); the key
# is the runner image and the Playwright version, so the set fits this machine. A miss, or a
# hit that doesn't install, downloads the missing packages into <dir> once (apt-get update and
# the download each get a time limit and one retry), then installs from it. Either way, ends by
# asking Playwright whether anything is still missing.
#
# Prints the last line `deps: cache` or `deps: downloaded` (the caller saves <dir> only after a
# download). Needs passwordless sudo and apt (GitHub's Ubuntu runners). Exit codes: 64 usage,
# 1 failed.
set -euo pipefail

if [ $# -ne 1 ]; then
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
fi
dir="$1"
mkdir -p "$dir"

# Up to 2 tries of `limit` seconds each, for a slow mirror (apt's own retries cover errors).
bounded() {
  local limit="$1" try
  shift
  for try in 1 2; do
    if sudo timeout -k 15 "$limit" "$@"; then return 0; fi
    echo "::warning::attempt $try of 2 failed or took over ${limit}s: $*"
  done
  return 1
}

# apt orders the install (upgrades with Breaks, like libasound2-data, need it; plain dpkg -i
# fails), but sees no repository: no sources and an empty lists folder. Otherwise it picks the
# repository's copy of the same version (its lists may differ from the files, e.g. amd64v3
# builds) and refuses to fetch it. The set is complete for this image (apt chose it on a machine
# like this one), so nothing else is needed.
install_from_dir() {
  local debs=("$dir"/*.deb) lists status
  [ -e "${debs[0]}" ] || return 1
  lists="$(mktemp -d)"
  mkdir -p "$lists/partial"
  status=0
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends --no-download \
    -o Dir::Etc::SourceList=/dev/null -o Dir::Etc::SourceParts=/dev/null \
    -o Dir::State::Lists="$lists" -o Dir::Cache::archives="$dir" "${debs[@]}" || status=$?
  sudo rm -rf "$lists" "$dir/partial" "$dir/lock"
  return "$status"
}

# The packages Playwright would install for Chromium that this machine lacks: its dry run
# simulates the install and lists them. Empty when nothing is missing.
missing() {
  local out code=0
  out="$(pnpm exec playwright install-deps --dry-run chromium 2>&1)" || code=$?
  if [ "$code" -eq 0 ]; then return 0; fi
  # "Missing system dependencies (N):" then one "  <package>" per line.
  sed -n 's/^  \([a-z0-9][a-z0-9.+:-]*\)$/\1/p' <<< "$out" | grep . || {
    echo "playwright install-deps --dry-run failed (exit $code):" >&2
    echo "$out" >&2
    return 1
  }
}

# Nothing left to install, by Playwright's own check.
complete() {
  local left
  left="$(missing)" || return 1
  [ -z "$left" ] && return 0
  echo "Still missing: $(tr '\n' ' ' <<< "$left")"
  return 1
}

source=cache
if ! { install_from_dir && complete; }; then
  echo "No usable package cache: downloading once."
  source=downloaded
  rm -f "$dir"/*.deb
  bounded 180 apt-get update -q -o Acquire::Retries=3
  packages="$(missing)"
  if [ -n "$packages" ]; then
    mkdir -p "$dir/partial"
    # shellcheck disable=SC2086 # one package name per word
    bounded 300 apt-get install -y -q --no-install-recommends --download-only \
      -o Acquire::Retries=3 -o Dir::Cache::archives="$dir" $packages
    sudo rm -rf "$dir/partial" "$dir/lock"
    sudo chown -R "$(id -u):$(id -g)" "$dir"
    install_from_dir
  fi
  complete || { echo "::error::Chromium's system packages are still missing after the download"; exit 1; }
fi
echo "$(find "$dir" -maxdepth 1 -name '*.deb' | wc -l) packages in $dir"
echo "deps: $source"
