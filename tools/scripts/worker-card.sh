#!/usr/bin/env bash
# Writes the worker Raspberry Pi system to a card or USB SSD, so a Raspberry Pi 4 Model B
# starts as our image the first time with nothing typed on it (CWA-12, CWA-30). Nothing secret
# goes on the card (CWA-19). Guide: docs/runbooks/worker-os.md, "Write a Pi's card".
#
#   tools/scripts/worker-card.sh --disk worker-os-pi.raw.zst /dev/sdX   # on a PC
#   tools/scripts/worker-card.sh /dev/sdX                               # on Arm
#   tools/scripts/worker-card.sh --image localhost/worker-os-pi --yes /dev/loop0
#
# Two ways, by the machine it runs on:
# - On an Arm machine it installs the Pi image with bootc and then copies the Pi's start files
#   (firmware, config.txt, device trees, U-Boot) from the image onto the card's first partition,
#   in one run. --image picks the image (default: the dev tag on GitHub's registry); a name
#   starting with localhost/ is a local build in root's Podman store (`sudo podman build`).
#   CI runs this way against a file and publishes the result as the disk file.
# - On a PC it writes that disk file (--disk; .raw or .raw.zst), which already holds both.
#   bootc cannot install an Arm image under emulation: it enters other mount namespaces, which
#   the emulator refuses.
# --yes skips the typed confirmation (CI, against a loop device); every other check still runs.
#
# Either way the Pi then follows the dev tag on GitHub's registry (CWA-16), and the firmware on
# the card stays as written until the card is written again. The device must be removable or on
# USB, unmounted and not this machine's system disk; a loop device is accepted too, so the
# script can be tried against a file. Needs podman (Arm way) or zstd (disk file), and sudo.
#
# The checks run twice: before the confirmation, and again just before the device is erased,
# after any download. In between, a desktop may mount the card by itself, or the card may be
# pulled and its name given to another disk. So the script notes the device's identity at the
# start (kernel number, disk sequence number, size, serial, WWN, model: the disk sequence number
# is new each time any disk appears, even under a reused name) and refuses if it changed. Before
# the second check it tells udisks, which does the automounting on Fedora's and Arch's desktops,
# to leave the device and its partitions alone (a udev rule in /run setting UDISKS_IGNORE),
# until the script ends. Locking the device with flock would stop udev too, and bootc needs udev
# to see the partitions it makes.
set -euo pipefail

registry_image=ghcr.io/he-is-real/worker-os-pi:dev
image="$registry_image"
disk=
yes=no
device=

say() { echo "worker-card: $*" >&2; }
die() {
  say "$*"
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
  die "on this $(uname -m) machine give the disk file CI builds: --disk <file> (docs/runbooks/worker-os.md)"
fi

# --- Is this a device we may erase? ---------------------------------------------------------
# Run before the confirmation and again just before writing; dies on the first problem.
check_device() {
  [ -b "$device" ] || die "$device is not a block device"
  real="$(readlink -f "$device")"
  local type removable transport
  read -r type removable transport < <(lsblk -dno TYPE,RM,TRAN "$real" | awk '{print $1, $2, ($3 == "" ? "-" : $3)}')
  case "$type" in
    disk) [ "$removable" = 1 ] || [ "$transport" = usb ] ||
      die "$device is not removable and not on USB: refusing, it may be an internal disk" ;;
    loop) ;;
    *) die "$device is a $type, not a whole disk: give the disk, for example /dev/sdb, not /dev/sdb1" ;;
  esac
  # Every disk under /, /boot, /boot/efi and /usr, followed through partitions, LVM and encryption.
  local system_disks
  system_disks="$(for mount in / /boot /boot/efi /usr; do
    source="$(findmnt -nvo SOURCE "$mount" 2>/dev/null)" || continue
    lsblk -nspro NAME,TYPE "$source" 2>/dev/null | awk '$2 == "disk" || $2 == "loop" {print $1}'
  done | sort -u)"
  if grep -qxF "$real" <<<"$system_disks"; then die "$device holds this machine's own system: refusing"; fi
  local mounted
  mounted="$(lsblk -nrpo NAME,MOUNTPOINTS "$real" | awk 'NF > 1 {print $1 " on " $2}')"
  [ -z "$mounted" ] || die "$device is in use, unmount it first: $mounted"
}

identity() { lsblk -dbnPo MAJ:MIN,DISK-SEQ,SIZE,SERIAL,WWN,MODEL "$real"; }

# Keep udisks from mounting the device or its partitions until the script ends.
hold_rule=
release() {
  if [ -n "$hold_rule" ]; then
    sudo rm -f "$hold_rule"
    sudo udevadm control --reload || true
  fi
}
trap release EXIT
hold_device() {
  if [ ! -S /run/udev/control ]; then
    say "no udev on this machine, so nothing mounts $device by itself"
    return
  fi
  local name="${real##*/}" parts
  # Partitions of a name ending in a digit get a p: loop0p1, mmcblk0p1; otherwise sdb1.
  case "$name" in
    *[0-9]) parts="${name}p[0-9]*" ;;
    *) parts="${name}[0-9]*" ;;
  esac
  # A running udev does not create /run/udev/rules.d itself; most hosts have none until asked.
  sudo mkdir -p /run/udev/rules.d
  hold_rule="/run/udev/rules.d/99-worker-card-$$.rules"
  printf 'KERNEL=="%s|%s", ENV{UDISKS_IGNORE}="1", ENV{UDISKS_AUTO}="0"\n' "$name" "$parts" |
    sudo tee "$hold_rule" >/dev/null
  sudo udevadm control --reload
  # shellcheck disable=SC2046 # one argument per partition
  sudo udevadm trigger --action=change --settle "$real" $(lsblk -nrpo NAME "$real" | tail -n +2)
}

# Just before erasing: hold the device, then every check again, and the same device as before.
recheck_device() {
  hold_device
  check_device
  [ "$(identity)" = "$start_identity" ] ||
    die "$device is not the device it was when this started (was: $start_identity; now: $(identity)); nothing was written"
}

check_device
start_identity="$(identity)"
say "this erases everything on $device:"
lsblk -o NAME,SIZE,TYPE,TRAN,RM,MODEL,FSTYPE,LABEL "$real" >&2
say "and writes ${disk:-$image} to it."
if [ "$yes" = yes ]; then
  say "--yes given: not asking for the device name"
else
  read -r -p "Type the device name ($device) to go on: " answer
  [ "$answer" = "$device" ] || die "not confirmed; nothing was written"
fi

# --- A PC: write the disk file --------------------------------------------------------------
if [ -n "$disk" ]; then
  recheck_device
  say "writing $disk"
  case "$disk" in
    *.zst) zstd -dc "$disk" ;;
    *) cat "$disk" ;;
  esac | sudo dd of="$real" bs=4M iflag=fullblock oflag=direct conv=fsync status=progress
  # The disk file is smaller than the card: the Pi grows its last partition at first start.
  sudo blockdev --rereadpt "$real" 2>/dev/null || true
  lsblk -o NAME,SIZE,FSTYPE,LABEL,PARTTYPENAME "$real" >&2
  say "done; put it in the Pi, plug in network and power"
  exit 0
fi

# --- An Arm machine: install, then copy the start files -------------------------------------
# Rootful Podman, because bootc reads the image it runs in straight from root's Podman store
# (containers-storage, /var/lib/containers) and enters this machine's namespaces (--pid=host).
if [[ "$image" == localhost/* ]]; then
  sudo podman image exists "$image" || die "no $image in root's Podman store: build it with sudo podman build"
else
  sudo podman pull --platform linux/arm64 "$image" >&2
fi
recheck_device
# The disk sequence number the identity check just confirmed, not a fresh read: a disk that
# took the name since then must not become the one accepted inside.
diskseq="$(sed -n 's/.*DISK-SEQ="\([^"]*\)".*/\1/p' <<<"$start_identity")"
# The Pi's firmware looks for its start files at the root of the first FAT partition, where
# bootupd writes only EFI/. The image keeps them in /usr/lib/worker-os/pi-boot. The disk
# sequence number is checked once more inside, as the last step before bootc erases it.
sudo podman run --rm --privileged --pid=host --platform linux/arm64 \
  --security-opt label=type:unconfined_t \
  -v /dev:/dev -v /run/udev:/run/udev:ro -v /var/lib/containers:/var/lib/containers \
  -e DEVICE="$real" -e DISKSEQ="$diskseq" -e TARGET_REF="$registry_image" \
  "$image" bash -euo pipefail -c '
    if [ -n "$DISKSEQ" ] && [ "$(cat "/sys/class/block/${DEVICE##*/}/diskseq")" != "$DISKSEQ" ]; then
      echo "worker-card: $DEVICE changed just before the install; nothing was written" >&2; exit 1
    fi
    bootc install to-disk --wipe --generic-image --target-imgref "$TARGET_REF" "$DEVICE"
    udevadm settle
    esp="$(lsblk -nrpo NAME,PARTTYPE "$DEVICE" | awk "tolower(\$2) == \"c12a7328-f81f-11d2-ba4b-00a0c93ec93b\" {print \$1}")"
    [ -n "$esp" ] || { echo "worker-card: no EFI partition on $DEVICE after install" >&2; exit 1; }
    mnt="$(mktemp -d)"
    mount "$esp" "$mnt"
    cp -r /usr/lib/worker-os/pi-boot/. "$mnt/"
    umount "$mnt"
  '
say "done; put it in the Pi, plug in network and power"
