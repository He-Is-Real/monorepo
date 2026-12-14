#!/usr/bin/env bash
# Checks that a worker machine can carry the worker image its operating system names, the way
# bootc fetches it: into a disk file (tools/scripts/worker-disk.sh, `bootc install`), and on an
# update (`bootc upgrade`). Then that the machine finds it at start, as its unit does
# (Pull=never, from bootc's store), and that it is for the machine's processor. CI runs it on
# every pull request that touches the worker OS, for both machines, on the worker the OS image
# would name if merged now (.github/workflows/worker-os.yml): a failure here otherwise first
# shows at a merge, when both disk files fail and nothing is published. Guide:
# docs/runbooks/worker-os.md, "The media worker".
#
#   tools/scripts/worker-bound-image-check.sh --arch arm64 ghcr.io/he-is-real/media-worker@sha256:<digest>
#
# It runs what bootc runs (bootc-dev/bootc, crates/lib/src/podstorage.rs), in the mode
# worker-disk.sh passes to `bootc install --bound-images` (tools/scripts/worker-bound-images.sh):
#   pull:   `podman image pull <ref>` into bootc's store, as `bootc upgrade` does too.
#   stored: the image is pulled into root's store first, then copied into bootc's store with
#           `podman image push --remove-signatures <ref> containers-storage:[overlay@<bootc
#           store>+<run dir>]<ref>`. That copy refuses a reference by digest: "Digest of source
#           image's manifest would not match destination reference" for a multi-platform index's
#           digest, and "would require changing layer representation" for a platform's own one.
#
# Rootless, in stores of its own under a temporary folder that it removes; it never touches the
# user's or root's Podman store. Needs about twice the image's unpacked size free in $TMPDIR (or
# /var/tmp).
set -euo pipefail

# shellcheck source=tools/scripts/worker-bound-images.sh
. "$(dirname "${BASH_SOURCE[0]}")/worker-bound-images.sh"

say() { echo "worker-bound-image-check: $*" >&2; }
die() {
  say "$*"
  exit 1
}

arch=
ref=
while [ $# -gt 0 ]; do
  case "$1" in
    --arch)
      [ $# -ge 2 ] || die "--arch needs a value"
      arch="$2"
      shift
      ;;
    -*) die "unknown argument $1" ;;
    *)
      [ -z "$ref" ] || die "give one image reference"
      ref="$1"
      ;;
  esac
  shift
done
case "$arch" in
  amd64 | arm64) ;;
  *) die "give --arch amd64 or --arch arm64" ;;
esac
[[ "$ref" == *@sha256:* && "$ref" != localhost/* ]] ||
  die "give the image on its registry by digest (<name>@sha256:<digest>), as the OS image names it"
mode="$(worker_bound_images_mode "$ref")"

tmp="$(mktemp -d "${TMPDIR:-/var/tmp}/worker-bound-image.XXXXXX")"
cleanup() {
  # Overlay layers are owned by sub-ids of the user: remove them from inside its namespace.
  podman unshare rm -rf "$tmp" 2>/dev/null || rm -rf "$tmp"
}
trap cleanup EXIT
# bootc's own store on the machine (/usr/lib/bootc/storage), and root's store on the machine
# that makes the disk file.
bootc=(podman --root "$tmp/bootc" --runroot "$tmp/bootc-run")
host=(podman --root "$tmp/host" --runroot "$tmp/host-run")

case "$mode" in
  pull)
    say "pulling $ref for linux/$arch into bootc's store, as bootc install --bound-images pull and bootc upgrade do"
    "${bootc[@]}" image pull -q --platform "linux/$arch" "$ref" >/dev/null
    ;;
  stored)
    say "pulling $ref for linux/$arch into host storage"
    "${host[@]}" pull -q --platform "linux/$arch" "$ref" >/dev/null
    say "copying $ref from host storage into bootc's store, as bootc install --bound-images stored does"
    "${host[@]}" image push --remove-signatures "$ref" \
      "containers-storage:[overlay@$tmp/bootc+$tmp/bootc-run]$ref"
    ;;
  *) die "worker-bound-images.sh gave no mode bootc knows: $mode" ;;
esac

# The machine's unit: an empty store of its own with bootc's as a read-only extra store, and
# the image by the same reference.
unit=(podman --root "$tmp/unit" --runroot "$tmp/unit-run" --storage-opt "additionalimagestore=$tmp/bootc")
"${unit[@]}" image exists "$ref" || die "the machine's unit would not find $ref in bootc's store"
got="$("${unit[@]}" image inspect --format '{{.Architecture}}' "$ref")"
[ "$got" = "$arch" ] || die "$ref is for $got, not $arch: the machine could not run it"
say "ok: bootc can put $ref in the store of a machine for $arch ($mode), and its unit finds it there"
