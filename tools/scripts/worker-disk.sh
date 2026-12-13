#!/usr/bin/env bash
# Makes a worker machine's disk file from its container image: a compressed .img.xz that
# Raspberry Pi Imager, balenaEtcher, Rufus or dd writes to a Pi's card or USB SSD, or to a PC's
# disk (CWA-41). CI makes one for each target and publishes both with each image from main.
# Nothing secret goes in (CWA-19). Guide: docs/runbooks/worker-os.md, "Make a disk file".
#
#   tools/scripts/worker-disk.sh --target pc
#   tools/scripts/worker-disk.sh --target pi --source localhost/worker-os-pi --output /var/tmp/pi.img.xz
#
# --source is the image to install: a registry reference (default: the target's dev tag on
# GitHub's registry), or a name starting with localhost/ for a build in root's Podman store
# (`sudo podman build`). Whatever the source, the installed machine follows the target's dev tag
# (CWA-16). --output must end in .img.xz (default: worker-os-<target>.img.xz here), or in .img
# for a file left uncompressed, for a virtual machine.
#
# Needs Linux, rootful Podman (sudo), losetup and xz. It writes only the new file, through a
# loop device it makes and removes itself; it never writes a disk. The machine running it must
# have the target's processor, because bootc cannot install an image under emulation (it enters
# other mount namespaces, which the emulator refuses): a Pi's file is made on an Arm machine, as
# CI does, and a PC's on an Intel or AMD one.
set -euo pipefail

# shellcheck source=tools/scripts/worker-bound-images.sh
. "$(dirname "${BASH_SOURCE[0]}")/worker-bound-images.sh"

target=
source=
output=
# A Pi or PC grows its root partition to fill the card or disk at first start (CWA-43).
size=8G

say() { echo "worker-disk: $*" >&2; }
die() {
  say "$*"
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --target | --source | --output)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --target) target="$2" ;;
        --source) source="$2" ;;
        --output) output="$2" ;;
      esac
      shift
      ;;
    *) die "unknown argument $1 (give --target pi|pc, and optionally --source <image> --output <file>)" ;;
  esac
  shift
done

case "$target" in
  pi) arch=arm64 machine=aarch64 ;;
  pc) arch=amd64 machine=x86_64 ;;
  *) die "give --target pi or --target pc" ;;
esac
registry_image="ghcr.io/he-is-real/worker-os-$target:dev"
source="${source:-$registry_image}"
output="${output:-worker-os-$target.img.xz}"
case "$output" in
  *.img.xz) raw="${output%.xz}" ;;
  *.img) raw="$output" ;;
  *) die "--output must end in .img.xz (or .img to leave it uncompressed)" ;;
esac
for file in "$raw" "$output"; do
  [ ! -e "$file" ] || die "$file already exists: remove it or give another --output"
done
[ "$(uname -m)" = "$machine" ] ||
  die "a $target disk file needs a $machine machine; this is $(uname -m), and bootc cannot install under emulation"

# Rootful Podman, because bootc reads the image it runs in straight from root's Podman store
# (containers-storage, /var/lib/containers) and enters this machine's namespaces (--pid=host).
if [[ "$source" == localhost/* ]]; then
  sudo podman image exists "$source" || die "no $source in root's Podman store: build it with sudo podman build"
else
  sudo podman pull --platform "linux/$arch" "$source" >&2
fi

# The program images the system names (bootc's bound images, today the media worker's) go into
# the disk file with it, so a new machine runs them without downloading first. One on a registry
# (by digest) is pulled by bootc itself into the disk's own store, as an update does on a
# machine; a localhost/ one is copied from root's Podman store, so it must be there, as for the
# source (tools/scripts/worker-bound-images.sh says why).
bound="$(sudo podman run --rm --platform "linux/$arch" --entrypoint sh "$source" -c \
  'for f in /usr/lib/bootc/bound-images.d/*; do [ -e "$f" ] && sed -n "s/^Image=//p" "$f"; done; true')"
# shellcheck disable=SC2086 # one image per word
bound_mode="$(worker_bound_images_mode $bound)" || die "$source cannot be installed"
for image in $bound; do
  if [[ "$image" == localhost/* ]]; then
    sudo podman image exists "$image" || die "$source names $image, which is not in root's Podman store"
  fi
done

loop=
finished=no
# A desktop may mount the new partitions by itself (udisks) once the install lets go of them.
# Unmount them first: a mounted loop device is only removed when unmounted, and the mount
# would keep writing to the file while it is compressed.
release_loop() {
  local parts
  parts="$(lsblk -nrpo NAME,MOUNTPOINTS "$loop" 2>/dev/null | awk 'NF > 1 {print $1}')" || true
  for part in $parts; do sudo umount "$part"; done
  sudo losetup -d "$loop"
  loop=
}
cleanup() {
  if [ -n "$loop" ]; then release_loop || true; fi
  if [ "$finished" != yes ]; then rm -f "$raw"; fi
}
trap cleanup EXIT

truncate -s "$size" "$raw"
loop="$(sudo losetup -fP --show "$raw")"
say "installing $source into $raw through $loop"
# The Pi's firmware looks for its start files at the root of the first FAT partition, where
# bootupd writes only EFI/. The image keeps them in /usr/lib/worker-os/pi-boot.
sudo podman run --rm --privileged --pid=host --platform "linux/$arch" \
  --security-opt label=type:unconfined_t \
  -v /dev:/dev -v /run/udev:/run/udev:ro -v /var/lib/containers:/var/lib/containers \
  -e DEVICE="$loop" -e TARGET="$target" -e TARGET_REF="$registry_image" -e BOUND_IMAGES="$bound_mode" \
  "$source" bash -euo pipefail -c '
    bootc install to-disk --wipe --generic-image --target-imgref "$TARGET_REF" \
      --bound-images "$BOUND_IMAGES" "$DEVICE"
    udevadm settle
    esp="$(lsblk -nrpo NAME,PARTTYPE "$DEVICE" | awk "tolower(\$2) == \"c12a7328-f81f-11d2-ba4b-00a0c93ec93b\" {print \$1}")"
    [ -n "$esp" ] || { echo "worker-disk: no EFI partition after install" >&2; exit 1; }
    mnt="$(mktemp -d)"
    mount "$esp" "$mnt"
    if [ "$TARGET" = pi ]; then
      cp -r /usr/lib/worker-os/pi-boot/. "$mnt/"
      test -f "$mnt/config.txt" && test -f "$mnt/rpi-u-boot.bin"
    fi
    test -d "$mnt/EFI"
    umount "$mnt"
  '
release_loop

if [ "$raw" != "$output" ]; then
  say "compressing to $output"
  # xz replaces the file it compresses.
  xz -T0 "$raw"
fi
finished=yes
ls -l "$output" >&2
say "done: write $output with Raspberry Pi Imager, balenaEtcher, Rufus or dd"
