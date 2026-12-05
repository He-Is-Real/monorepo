#!/usr/bin/env bash
# Writes the church-worker Raspberry Pi system to a card or USB SSD, so a Raspberry Pi 4 Model B
# starts as our image the first time with nothing typed on it (CWA-12, CWA-30). Nothing secret
# goes on the card (CWA-19). Guide: docs/runbooks/church-workers.md, "Write a Pi's card".
#
#   tools/scripts/church-worker-card.sh --disk church-worker-pi.raw.zst /dev/sdX   # on a PC
#   tools/scripts/church-worker-card.sh /dev/sdX                                   # on Arm
#   tools/scripts/church-worker-card.sh --image localhost/church-worker-os-pi --yes /dev/loop0
#
# Two ways, by the machine it runs on:
# - On an Arm machine it installs the Pi image with bootc and then copies the Pi's start files
#   (firmware, config.txt, device trees, U-Boot) from the image onto the card's first partition,
#   in one run. --image picks the image (default: the dev tag on GitHub's registry); a name
#   starting with localhost/ is a local build. CI runs this way against a file and publishes
#   the result as the disk file.
# - On a PC it writes that disk file (--disk; .raw or .raw.zst), which already holds both.
#   bootc cannot install an Arm image under emulation: it enters other mount namespaces, which
#   the emulator refuses.
# --yes skips the typed confirmation.
#
# Either way the Pi then follows the dev tag on GitHub's registry (CWA-16), and the firmware on
# the card stays as written until the card is written again. The device must be removable or on
# USB, unmounted and not this machine's system disk; a loop device is accepted too, so the
# script can be tried against a file. Needs docker (Arm way) or zstd (disk file), and sudo.
set -euo pipefail

registry_image=ghcr.io/he-is-real/church-worker-os-pi:dev
image="$registry_image"
disk=
yes=no
device=

die() {
  echo "church-worker-card: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --yes) yes=yes ;;
    --image | --disk)
      [ $# -ge 2 ] || die "$1 needs a value"
      if [ "$1" = --image ]; then image="$2"; else disk="$2"; fi
      shift
      ;;
    -*) die "unknown option $1" ;;
    *)
      [ -z "$device" ] || die "give one device"
      device="$1"
      ;;
  esac
  shift
done
[ -n "$device" ] || die "give the device to write, for example /dev/sdb (lsblk lists them)"
if [ -n "$disk" ]; then
  [ -f "$disk" ] || die "no disk file at $disk"
elif [ "$(uname -m)" != aarch64 ]; then
  die "on this $(uname -m) machine give the disk file CI builds: --disk <file> (docs/runbooks/church-workers.md)"
fi

# --- Is this a device we may erase? ---------------------------------------------------------
[ -b "$device" ] || die "$device is not a block device"
read -r type removable transport < <(lsblk -dno TYPE,RM,TRAN "$device" | awk '{print $1, $2, ($3 == "" ? "-" : $3)}')
case "$type" in
  disk) [ "$removable" = 1 ] || [ "$transport" = usb ] ||
    die "$device is not removable and not on USB: refusing, it may be an internal disk" ;;
  loop) ;;
  *) die "$device is a $type, not a whole disk: give the disk, for example /dev/sdb, not /dev/sdb1" ;;
esac
# Every disk under /, /boot, /boot/efi and /usr, followed through partitions, LVM and encryption.
system_disks="$(for mount in / /boot /boot/efi /usr; do
  source="$(findmnt -nvo SOURCE "$mount" 2>/dev/null)" || continue
  lsblk -nspro NAME,TYPE "$source" 2>/dev/null | awk '$2 == "disk" || $2 == "loop" {print $1}'
done | sort -u)"
real="$(readlink -f "$device")"
grep -qxF "$real" <<<"$system_disks" && die "$device holds this machine's own system: refusing"
mounted="$(lsblk -nrpo NAME,MOUNTPOINTS "$real" | awk 'NF > 1 {print $1 " on " $2}')"
[ -z "$mounted" ] || die "$device is in use, unmount it first: $mounted"

echo "church-worker-card: this erases everything on $device:" >&2
lsblk -o NAME,SIZE,TYPE,TRAN,RM,MODEL,FSTYPE,LABEL "$real" >&2
echo "church-worker-card: and writes ${disk:-$image} to it." >&2
if [ "$yes" != yes ]; then
  read -r -p "Type the device name ($device) to go on: " answer
  [ "$answer" = "$device" ] || die "not confirmed; nothing was written"
fi

# --- A PC: write the disk file --------------------------------------------------------------
if [ -n "$disk" ]; then
  echo "church-worker-card: writing $disk" >&2
  case "$disk" in
    *.zst) zstd -dc "$disk" ;;
    *) cat "$disk" ;;
  esac | sudo dd of="$real" bs=4M iflag=fullblock oflag=direct conv=fsync status=progress
  # The disk file is smaller than the card: the Pi grows its last partition at first start.
  sudo blockdev --rereadpt "$real" 2>/dev/null || true
  lsblk -o NAME,SIZE,FSTYPE,LABEL,PARTTYPENAME "$real" >&2
  echo "church-worker-card: done; put it in the Pi, plug in network and power" >&2
  exit 0
fi

# --- An Arm machine: install, then copy the start files -------------------------------------
# bootc installs from the image it runs in. A registry image is pulled; a local build is
# passed in as an archive, because bootc cannot read docker's own image store.
work="$(mktemp -d "${TMPDIR:-/var/tmp}/church-worker-card.XXXXXX")"
trap 'rm -rf "$work"' EXIT
if [[ "$image" == localhost/* ]]; then
  docker image save --platform linux/arm64 -o "$work/image.tar" "$image"
  source_ref=oci-archive:/work/image.tar
else
  docker pull --platform linux/arm64 "$image" >&2
  source_ref="docker://$image"
fi
# bootc runs some steps in this machine's own namespaces (--pid=host), and first checks that
# /var/lib/containers inside is the same folder as on this machine: podman's usual folder,
# which docker-only machines lack. It stays empty.
[ -d /var/lib/containers ] || sudo mkdir -p /var/lib/containers
# The Pi's firmware looks for its start files at the root of the first FAT partition, where
# bootupd writes only EFI/. The image keeps them in /usr/lib/church-worker/pi-boot.
docker run --rm --privileged --pid=host --platform linux/arm64 \
  --security-opt label=type:unconfined_t \
  -v /dev:/dev -v /run/udev:/run/udev:ro -v /var/lib/containers:/var/lib/containers -v "$work:/work" \
  -e DEVICE="$real" -e SOURCE_REF="$source_ref" -e TARGET_REF="$registry_image" \
  "$image" bash -euo pipefail -c '
    bootc install to-disk --wipe --generic-image --source-imgref "$SOURCE_REF" --target-imgref "$TARGET_REF" "$DEVICE"
    udevadm settle
    esp="$(lsblk -nrpo NAME,PARTTYPE "$DEVICE" | awk "tolower(\$2) == \"c12a7328-f81f-11d2-ba4b-00a0c93ec93b\" {print \$1}")"
    [ -n "$esp" ] || { echo "church-worker-card: no EFI partition on $DEVICE after install" >&2; exit 1; }
    mkdir /work/esp
    mount "$esp" /work/esp
    cp -r /usr/lib/church-worker/pi-boot/. /work/esp/
    umount /work/esp
  '
echo "church-worker-card: done; put it in the Pi, plug in network and power" >&2
