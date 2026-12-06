# Worker machines: the operating system

The worker machines are always-on computers at the church that will run background jobs. This page
covers their operating system: what it is, where its parts run, how a Raspberry Pi's card is made and
how a machine updates itself. No worker runs on them yet.

## Contents

- What is built
- Architecture
- Deployment
- A card becomes a running Pi
- A machine takes a new image
- Build the images on your machine
- Run the PC image as a virtual machine
- Write a Pi's card
- What the Pi's screen shows at first start
- Set up Wi-Fi on a Pi
- Not built yet

## What is built

One build file, `infra/worker-os/Containerfile`, makes two bootc images (CWA-29, CWA-30):

| Image                             | For                                        |
| --------------------------------- | ------------------------------------------ |
| `ghcr.io/he-is-real/worker-os-pc` | 64-bit Intel and AMD PCs (`linux/amd64`)   |
| `ghcr.io/he-is-real/worker-os-pi` | the Raspberry Pi 4 Model B (`linux/arm64`) |

Both start from Fedora's standard bootc base as shipped, pinned by digest (CWA-1, CWB-1, CWB-3). A
machine runs the image whole and replaces it whole to update (CWA-13). On top of the base, from
`infra/worker-os/rootfs/`:

- **Clock** (CWA-28): chronyd sets the clock from the internet at every start, stepping it straight
  to the right time. A unit that needs the time says `Requires=time-sync.target` and
  `After=time-sync.target`; that target waits, with no time limit, until the clock is set. If
  setting it fails (chronyd not running, say), the target fails and those units stay stopped.
  While the clock is not set, from 5 minutes after start and then every 30 minutes, the journal
  gets the warning "worker-os: cannot get internet time; updates and jobs wait until the clock is
  set from the internet" (CWA-35); `journalctl -t worker-os` shows it. It means the network blocks
  or cannot reach the internet's time servers; the machine uses no other clock source.
- **Watchdog**: systemd pets the hardware watchdog every few seconds; a machine that hangs for 15
  seconds restarts. The Pi's watchdog driver (`bcm2835_wdt`) is loaded at start.
- **Updates** (CWA-8c, CWA-14, CWA-15, CWA-16): the base's `bootc-fetch-apply-updates.timer` checks
  the registry every 15 minutes, on the quarter hour. When the dev tag points at a new image, the
  machine downloads it and restarts into it. The check waits for the network and the clock, and
  does not run if the clock could not be set; the next quarter hour tries again.
- **Hardening** (CWB-2), the parts that stand alone: a firewall that lets nothing in, stricter kernel
  settings, and a short list of blocked drivers. Each file says why.
- **The Pi's start files**: the Pi's firmware, `config.txt`, device trees and U-Boot, kept in the
  image under `/usr/lib/worker-os/pi-boot`; the packages they came from are listed in
  `/usr/lib/worker-os/pi-boot-packages.txt`.
- **The Pi's console and Wi-Fi** (CWA-36, CWA-37, CWA-38), Pi image only, from
  `infra/worker-os/pi/` and the Containerfile: the console on the Pi's screen and keyboard logs in
  as root by itself, with no password, in a large font (Terminus 32 px bold, twice the size Fedora
  picks for a small screen). Anyone with the Pi in hand has root; nobody can log in over the
  network. That console is Fedora's kmscon on tty1, set up in `/etc/kmscon/kmscon.conf`; if kmscon
  fails, Fedora starts a plain getty there instead, which also logs in as root by itself, in small
  text. The Pi's built-in Wi-Fi works and is set up at that console with `nmtui` or `nmcli`.
- **The Pi's card fills up at first start**, Pi image only: the disk file is 8 GiB, so at its first
  start the Pi grows the root partition (the last one) and its file system to the end of the card,
  before anything else uses the disk. Fedora's `bootc-generic-growpart.service` does it; Fedora runs
  it only in virtual machines, and a drop-in from `infra/worker-os/pi/` lets it run on the Pi. It
  runs at every start, and once the card is full it finds nothing to grow and changes nothing.
  `journalctl -b -u bootc-generic-growpart` shows what it did; `df -h /sysroot` shows the size.

The workflow `.github/workflows/worker-os.yml` builds both on each pull request that touches
them. On a merge to main it pushes both to GitHub's container registry as public packages, tagged
`dev` and `sha-<commit>` (CWA-3). Its Pi job also makes the Pi's disk file.

## Architecture

The parts and who talks to whom. Every arrow starts at the side that opens the connection: nothing
connects in to a worker machine (CWA-14).

```mermaid
flowchart LR
  ci[GitHub Actions<br/>builds both images and the Pi disk file]
  ghcr[(GitHub container registry<br/>worker-os-pc, worker-os-pi)]
  fedora[(Fedora package mirrors)]
  ntp[NTP pool]
  dev[Developer's computer<br/>worker-card.sh]
  subgraph machine[Worker machine: PC or Pi]
    timer[bootc update timer]
    chrony[chronyd]
    wd[systemd + hardware watchdog]
    fw[firewall: nothing in]
  end
  ci -- packages, at build --> fedora
  ci -- push on merge --> ghcr
  dev -- download disk file --> ci
  timer -- pull dev tag --> ghcr
  chrony -- time --> ntp
```

## Deployment

What runs where.

```mermaid
flowchart TB
  subgraph github[GitHub]
    runner_pc[ubuntu-24.04 runner: PC image]
    runner_pi[ubuntu-24.04-arm runner: Pi image and disk file]
    registry[(Container registry, public)]
    artefact[(Actions artefact from main: worker-os-pi.raw.zst, 7 days)]
  end
  subgraph laptop[Developer's computer]
    script[tools/scripts/worker-card.sh]
    vm[The PC image as a virtual machine]
  end
  subgraph church[Church]
    pc[PC: worker-os-pc]
    pi[Raspberry Pi 4: worker-os-pi on a card or USB SSD]
  end
  runner_pc --> registry
  runner_pi --> registry
  runner_pi --> artefact
  artefact --> script
  script -- writes --> pi
  registry --> pc
  registry --> pi
  registry --> vm
```

## A card becomes a running Pi

Nothing secret is on the card (CWA-12, CWA-19). With a network cable, nothing is typed on the Pi;
for Wi-Fi, one network is set up at its console first ("Set up Wi-Fi on a Pi").

```mermaid
sequenceDiagram
  participant CI as GitHub Actions (Arm runner)
  participant Dev as Developer's computer
  participant Card as Card or USB SSD
  participant Pi as Raspberry Pi 4
  participant Reg as Container registry
  participant NTP as NTP pool
  CI->>CI: build the Pi image
  CI->>CI: bootc install to a file, then copy the start files to its first partition
  CI->>Dev: disk file worker-os-pi.raw.zst (artefact)
  Dev->>Card: worker-card.sh --disk ... writes it
  Dev->>Pi: card in, network and power plugged
  Pi->>Card: firmware reads config.txt, starts U-Boot (rpi-u-boot.bin)
  Pi->>Card: U-Boot starts GRUB the EFI way, GRUB starts Fedora
  Pi->>Pi: firewall up before the network; watchdog on; last partition grows to fill the card
  Pi->>NTP: chronyd asks the time
  NTP-->>Pi: clock stepped; time-sync.target reached
  Pi->>Pi: root prompt on the screen, in a large font
  Pi->>Reg: at the next quarter hour, the first update check (next section)
```

## A machine takes a new image

Every machine takes a new image at its next check; no machine goes first (CWA-15).

```mermaid
sequenceDiagram
  participant Dev as Developer
  participant CI as GitHub Actions
  participant Reg as Container registry
  participant M as Worker machine
  Dev->>CI: merge to main, touching the image
  CI->>CI: build the PC and Pi images
  CI->>Reg: push the commit tag, move dev
  Note over M: timer fires every 15 minutes, on the quarter hour
  M->>M: wait for the network and a set clock
  M->>Reg: what is behind the dev tag?
  Reg-->>M: digest
  alt same digest as running
    M->>M: nothing to do
  else new digest
    M->>Reg: download the changed layers
    M->>M: stage the new image beside the running one
    M->>M: restart into the new image; the old one stays in the boot menu
  end
```

## Build the images on your machine

These images use Podman, where the rest of the repository uses Docker, because bootc reads images
from Podman's store (containers-storage) and checks signatures through the same tools. Build as root
(`sudo podman`), so the image is in the store that `bootc install` reads (Fedora and Arch: the
`podman` package). The Pi image builds under emulation on a PC; register it once per boot:

```bash
sudo podman run --privileged --rm docker.io/tonistiigi/binfmt --install arm64
sudo podman build --platform linux/amd64 -f infra/worker-os/Containerfile -t localhost/worker-os-pc infra/worker-os
sudo podman build --platform linux/arm64 -f infra/worker-os/Containerfile -t localhost/worker-os-pi infra/worker-os
sudo podman run --rm --platform linux/arm64 localhost/worker-os-pi ls /usr/lib/worker-os/pi-boot
```

The build ends with `bootc container lint`. Once the base is downloaded, the PC image takes under a
minute and the Pi image about 2 minutes. Each is about 3.5 GB unpacked.

## Run the PC image as a virtual machine

The same image runs as a virtual machine (CWA-25). Install it to a file, then start the file with
QEMU and UEFI firmware (Fedora: `qemu-system-x86-core edk2-ovmf`). Needs about 4 GB of free disk.
Run it from the checkout's root: the disk, firmware settings and shell socket go in
`tmp/worker-os-vm/`, which git ignores.

```bash
mkdir -p tmp/worker-os-vm && cd tmp/worker-os-vm    # git ignores tmp/
truncate -s 8G pc.img
loop=$(sudo losetup -fP --show pc.img)
sudo podman run --rm --privileged --pid=host --security-opt label=type:unconfined_t \
  -v /dev:/dev -v /run/udev:/run/udev:ro -v /var/lib/containers:/var/lib/containers \
  localhost/worker-os-pc bootc install to-disk --wipe --generic-image \
  --target-imgref ghcr.io/he-is-real/worker-os-pc:dev \
  --karg console=ttyS0 --karg systemd.debug_shell=ttyS1 "$loop"
sudo losetup -d "$loop"    # unmount first if your desktop mounted its partitions
cp /usr/share/edk2/ovmf/OVMF_VARS.fd vars.fd
qemu-system-x86_64 -enable-kvm -m 2048 -smp 2 -machine q35 -nographic \
  -drive if=pflash,format=raw,readonly=on,file=/usr/share/edk2/ovmf/OVMF_CODE.fd \
  -drive if=pflash,format=raw,file=vars.fd -drive file=pc.img,format=raw,if=virtio \
  -netdev user,id=n0 -device virtio-net-pci,netdev=n0 -device i6300esb \
  -serial mon:stdio -serial unix:shell.sock,server,nowait
```

bootc installs the image it runs in, read from root's Podman store through the
`/var/lib/containers` mount. `--generic-image` installs every boot loader and leaves your own machine's firmware settings alone;
without it, a machine started the old BIOS way installs no EFI loader. The two `--karg` lines are for
testing only: the first puts the console on the terminal, the second opens a root shell on
`shell.sock` (`socat - UNIX-CONNECT:shell.sock`), because the image has no login yet. `i6300esb`
gives the virtual machine a watchdog.

## Write a Pi's card

On a PC, write the disk file that CI builds; bootc cannot install an Arm image under emulation.

1. Download the disk file from the latest successful run of "Worker OS" on main. Only main's
   runs publish `worker-os-pi-disk`; a pull request's run keeps `worker-os-pi-disk-pull-request`,
   for testing that pull request's own changes, and anyone can open a pull request.

   ```bash
   gh run list -R He-Is-Real/monorepo --workflow worker-os.yml --branch main --event push -L 5
   gh run download <run id> -R He-Is-Real/monorepo -n worker-os-pi-disk -D /var/tmp/pi-disk
   ```

2. Put the card or USB SSD in, find it with `lsblk -o NAME,SIZE,TRAN,RM,MODEL`, and write it:

   ```bash
   tools/scripts/worker-card.sh --disk /var/tmp/pi-disk/worker-os-pi.raw.zst /dev/sdX
   ```

   The script refuses a disk that is not removable or on USB, is mounted, or holds your system. It
   shows what it will erase and asks you to type the device name back. Just before writing it
   checks all of that again, and refuses if the device is not the one it was at the start (pulled
   out and its name given to another disk). While it writes, your desktop leaves the card alone:
   a udev rule in `/run` tells udisks not to mount it, removed when the script ends.

On an Arm computer the script installs the image and copies the start files itself:
`tools/scripts/worker-card.sh /dev/sdX` (the dev tag from the registry) or
`--image localhost/worker-os-pi` (a local build in root's Podman store). It runs the image with
`sudo podman`.

Whatever was written, the Pi then follows the dev tag on the registry. The start files on the card
stay as written until the card is written again (CWA-30).

## What the Pi's screen shows at first start

1. A rainbow square for a moment: the Pi's own firmware has started from the card.
2. U-Boot's text, ending in a countdown ("Hit any key to stop autoboot").
3. Perhaps GRUB's menu for a moment, with one Fedora Linux 45 entry chosen by itself (Fedora often
   hides it).
4. Fedora's start messages in small text. Meanwhile the root partition grows to fill the card,
   which shows no message on the screen.
5. The screen clears and the text turns large (about 50 columns by 15 lines on an 800 by 480
   screen): Fedora's welcome lines, then a root prompt such as `[root@fedora ~]#`, with no login
   asked. The system is up, and you can type commands as root. Typing `exit` brings a fresh root
   prompt.

If the screen stays black and the green light blinks in a repeating pattern, the Pi's boot program
(its EEPROM) may be older than September 2020 and unable to start from this card's partition table:
update it with Raspberry Pi Imager ("Misc utility images", "Bootloader"), then try again.

## Set up Wi-Fi on a Pi

At the Pi's root prompt, either open the menu tool and choose "Activate a connection":

```bash
nmtui
```

or connect by name; `--ask` asks for the password, so it is not left in the shell history:

```bash
nmcli device wifi list
nmcli device wifi connect "<network name>" --ask
```

Check it: in `nmcli device status`, the line of type `wifi` (usually `wlan0`) shows `connected`
and the network's name. The network is saved in `/etc/NetworkManager/system-connections`, which
image updates keep, so the Pi joins it again at every start. If no line of type `wifi` appears, the Wi-Fi chip did not
start: `dmesg | grep brcmfmac` shows why.

## Not built yet

- Refusing an image that CI did not sign.
- Login by certificate, and the remote shell.
- The certificate agent, enrolment, the Cloudflare tunnel and the heartbeat.
- The installer stick for PCs.
- Health checks that put back the previous image by themselves after a bad update. Until then a bad
  image is put back by choosing the older entry in GRUB's menu, or by writing the card again.
- A worker.
