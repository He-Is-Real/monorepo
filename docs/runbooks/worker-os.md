# Worker machines: the operating system

The worker machines are always-on Raspberry Pis at the church that run background jobs. A PC image
follows the Pi's, for tests on a developer's own PC only (SFD-9). This page covers their operating
system: what it is, where its parts run, how a disk file for a Raspberry Pi or a PC is made and
written, how a machine updates itself, how it enrols itself and keeps a worker certificate, how a developer or an agent opens a shell on one, and the media worker they carry: the
Pi runs it from power-on with transcription on; a PC carries it but runs it only when a person
starts it (CWA-44).

## Contents

- What is built
- Architecture
- Deployment
- A disk file becomes a running machine
- A machine takes a new image
- The media worker
- Program images are removed when unused
- Build the images on your machine
- Run the PC image as a virtual machine
- Get a disk file
- Write a disk file
- Make a disk file
- Beside another system on the same stick
- What the screen shows at first start
- Set up Wi-Fi
- Enrolment
- Shell
- Not built yet

## What is built

One build file, `infra/worker-os/Containerfile`, makes two bootc images (CWA-29, CWA-30):

| Image                             | For                                        |
| --------------------------------- | ------------------------------------------ |
| `ghcr.io/he-is-real/worker-os-pc` | 64-bit Intel and AMD PCs (`linux/amd64`)   |
| `ghcr.io/he-is-real/worker-os-pi` | the Raspberry Pi 4 Model B (`linux/arm64`) |

Both start from Fedora's standard bootc base as shipped, pinned by digest (CWA-1, CWB-1, CWB-3). The
PC image follows the Pi's: the same build file, base and worker image digest. It is only for tests on
a developer's own PC and never goes on a church machine (SFD-9).

A machine runs the image whole and replaces it whole to update (CWA-13). On top of the base, from
`infra/worker-os/rootfs/`:

- **Clock** (CWA-28): chronyd sets the clock from the internet at every start, stepping it straight
  to the right time. A unit that needs the time says `Requires=time-sync.target` and
  `After=time-sync.target`; that target waits, with no time limit, until the clock is set. If
  setting it fails (chronyd not running, say), the target fails and those units stay stopped. The
  media worker and the certificate agent check the target themselves instead, and try again by
  themselves (every minute and every 30 seconds).
  While the clock is not set, from 5 minutes after start and then every 30 minutes, the journal
  gets the warning "worker-os: cannot get internet time; updates and jobs wait until the clock is
  set from the internet" (CWA-35); `journalctl -t worker-os` shows it. It means the network blocks
  or cannot reach the internet's time servers; the machine uses no other clock source.
- **Watchdog**: systemd pets the hardware watchdog every few seconds; a machine that hangs for 15
  seconds restarts. The Pi's watchdog driver (`bcm2835_wdt`) is loaded at start.
- **Updates** (CWA-8c, CWA-14, CWA-15, CWA-16): the base's `bootc-fetch-apply-updates.timer` checks
  the registry every 15 minutes, on the quarter hour. When the dev tag points at a new image, the
  machine downloads it and restarts into it. The check waits for the network and the clock, and
  does not run if the clock could not be set; the next quarter hour tries again. The image masks
  `boot.automount`, which would otherwise stop every update from applying ("When an update does
  not apply").
- **Hardening** (CWB-2), the parts that stand alone: a firewall that lets nothing in, stricter kernel
  settings, and a short list of blocked drivers. Each file says why.
- **Console** (CWA-36, CWA-37, CWA-43), both images: the console on the machine's screen and
  keyboard logs in as root by itself, with no password, in a large font (Terminus 16 px bold drawn
  at twice its size, twice the size Fedora picks for a Pi's small screen). Ctrl and minus makes the
  text small (16 px) for the QR code of `worker-identity qr`; Ctrl and plus makes it large again.
  Anyone with the machine in hand has root; nobody can log in over the network except through the
  shell below (certificates only). That console is Fedora's kmscon on tty1, set up in
  `/etc/kmscon/kmscon.conf`; if kmscon fails, Fedora starts a plain getty there instead, which also
  logs in as root by itself, in small text. The serial console still asks for a login.
- **Wi-Fi** (CWA-38, CWA-43), both images: NetworkManager's Wi-Fi plugin, `nmtui` and the radio
  rules per country, so a Pi's built-in Wi-Fi or a PC's Wi-Fi card is set up at the console ("Set
  up Wi-Fi"). The Pi image also has its Wi-Fi chip's firmware and settings file.
- **The disk fills up at first start**, both images: a disk file is 8 GiB, so at its first start a
  machine grows the root partition and its file system into the free space right after it, before
  anything else uses the disk. Fedora's `bootc-generic-growpart.service` does it; Fedora runs it
  only in virtual machines, and a drop-in from `infra/worker-os/rootfs/` lets it run on bare
  metal. It runs at every start; when no free space follows the root partition it says
  "NOCHANGE" and changes nothing. `journalctl -b -u bootc-generic-growpart` shows what it did;
  `df -h /sysroot` shows the size.
- **Certificate agent** (CWA-4, CWA-8b, CWA-8h, CWA-8q, CWA-23, CWA-24), both images: at first
  start the machine names itself `cw-` and its wired network card's address without colons
  (`cw-3c970e1f22a4`), makes its own machine key and shows both, with its OpenTofu line, at the
  console's login; `worker-identity qr` shows a QR code of that line. It then asks the enrol
  service every 5 minutes until that line is applied, renews its 24-hour certificate every 6 hours, and enrols again by itself once the
  certificate has run out. "Enrolment" below. It is `apps/worker-agent`, one JavaScript file run by
  Fedora's Node.js 24, with `qrencode` for the QR code.
- **Shell** (CWA-21, CWA-22, CWA-5, CWA-8k, CWA-8l), both images: sshd on loopback that takes
  only 10-minute certificates from this environment's shell-ca, the account `developer` (root
  through `sudo`, no password), every command typed logged to the journal, and cloudflared
  holding the machine's Cloudflare tunnel open. All off until the machine is enrolled ("Shell").
- **The media worker** (CWA-31, CWA-44, TC9), both images: the worker image
  `ghcr.io/he-is-real/media-worker`, named by digest and downloaded with the system as a bootc
  bound image, run by systemd as the container `media-worker`. The Pi starts it once enrolled, with
  transcription on; a PC carries the same image but starts it only when a person does. "The media
  worker" below.
- **Unused program images are removed** (REQ-DIR-037, partly built), both images: at every start,
  so after every update, any image in root's Podman store that the system does not name goes. "Program
  images are removed when unused" below.
- **The Pi's start files**, Pi image only: the Pi's firmware, `config.txt`, device trees and U-Boot,
  kept in the image under `/usr/lib/worker-os/pi-boot`; the packages they came from are listed in
  `/usr/lib/worker-os/pi-boot-packages.txt`. `tools/scripts/worker-disk.sh` copies them onto the
  disk's first partition.

The workflow `.github/workflows/worker-os.yml` builds, in order, the worker image (only when its
files changed), then both system images, then both disk files, on each pull request that changes
them, and keeps the files as that run's artifacts for 7 days. Such a pull request can't merge until
those builds and tests pass: its last job, `worker-os`, is a check the ruleset `protect-main`
requires. It starts on every pull request and passes at once when nothing the images build changed,
so other pull requests don't wait for a build; a failed, cancelled or skipped build fails it. By itself, a change to the lockfile, a
shared library or the workspace's settings builds nothing unless it changes a file the images copy:
the workflow's first job makes those files before and after the change and compares them
(`tools/scripts/worker-os-changed.sh`). When it can't tell, everything is built. On main it compares
with the run before; if that one didn't succeed, everything is built. An old run that
builds images stops before it moves a `dev` tag when a newer run has finished, so re-run only the
newest. Each platform builds on a runner of its own processor, and the worker
image is tested there before anything uses it (its recogniser on a spoken sentence, its ffmpeg on
a picture video). A pull request's system images name the published `dev` worker by digest, not
the worker it built, so its disk files are made exactly as a merge makes them; first,
`tools/scripts/worker-bound-image-check.sh` checks that bootc can fetch that worker for each
machine and that the machine's unit finds it. On a merge to main it pushes the worker image (tags
`sha-<commit>` and `dev`, one multi-platform index for both processors), then both system images,
which name that index by its digest, or the worker's current `dev` digest when only the system
changed. bootc takes each machine's own platform from the index: `bootc upgrade` on a machine and
`bootc install --bound-images pull` in the disk script both pull it from the registry. All three are public packages on GitHub's container registry, tagged `dev` and
`sha-<commit>` (CWA-3). It then publishes both disk files, which hold the worker image too, as a
public pre-release named `worker-os-<date>-<commit>` (CWA-41). Only then do both system images'
`dev` tags move, so a machine never follows an image without its release (if either machine's
build fails, neither moves).

## Architecture

The parts and who talks to whom. Every arrow starts at the side that opens the connection: nothing
connects in to a worker machine (CWA-14).

```mermaid
flowchart LR
  ci[GitHub Actions<br/>builds the worker image, both system images and both disk files]
  ghcr[(GitHub container registry<br/>worker-os-pc, worker-os-pi, media-worker)]
  rel[(GitHub releases<br/>worker-os-pc.img.xz, worker-os-pi.img.xz)]
  fedora[(Fedora package mirrors)]
  ntp[NTP pool]
  dev[Anyone's computer<br/>any disk imager]
  subgraph gcp[Google Cloud, London: dev project]
    enrol[worker-enrol<br/>Cloud Run, open: first certificate]
    signer[cert-signer<br/>Cloud Run, media-worker only: renewal]
    kms[(Cloud KMS key worker-ca)]
    records[(machine records bucket)]
    sts[Google token service<br/>workload identity federation]
    pubsub[(Pub/Sub: media-jobs, transcribe-jobs)]
    writer[result writer<br/>Cloud Run workflow]
    sm[(Secret Manager)]
  end
  bunny[Bunny Stream]
  axiom[Axiom]
  subgraph machine[Worker machine: PC or Pi]
    timer[bootc update timer]
    chrony[chronyd]
    wd[systemd + hardware watchdog]
    fw[firewall: nothing in]
    agent[certificate agent]
    worker[media worker container<br/>worker, Dapr sidecar, ffmpeg, recogniser<br/>Pi: from power-on; PC: when a person starts it]
    cleanup[image cleanup, at every start]
  end
  ci -- packages, at build --> fedora
  ci -- push on merge --> ghcr
  ci -- publish on merge --> rel
  dev -- download disk file --> rel
  timer -- pull dev tag, and the worker image it names --> ghcr
  chrony -- time --> ntp
  agent -- enrol: name, key, signed time --> enrol
  agent -- certificate: token as media-worker --> sts
  agent -- every 6 h: renew --> signer
  enrol -- sign --> kms
  signer -- sign --> kms
  enrol -- newest certificate --> records
  signer -- newest certificate --> records
  worker -- token as media-worker, with the agent's certificate --> sts
  worker -- pull jobs --> pubsub
  worker -- answers, ID token --> writer
  worker -- read-only key --> sm
  worker -- download sound, upload picture video --> bunny
  worker -- logs --> axiom
  cfd[cloudflared] -- holds the tunnel open --> cloudflare[Cloudflare]
  cfd -- reads its tunnel token --> sm
  devm[A developer's machine<br/>worker-shell.sh, Cloudflare One Client] -- certificate --> shellsigner[shell-signer<br/>Cloud Run + KMS shell-ca]
  devm -- ssh to the machine's private address --> cloudflare
```

cloudflared runs on the machine; its tunnel carries a developer's ssh connection back in, but
the machine opened it, so the arrow starts there. The media worker reaches Google, Bunny and Axiom
outwards only; it and its Dapr sidecar listen on 127.0.0.1, and the firewall lets nothing in.

## Deployment

What runs where.

```mermaid
flowchart TB
  subgraph github[GitHub]
    worker_amd[ubuntu-24.04 runner: worker image for amd64, tested]
    worker_arm[ubuntu-24.04-arm runner: worker image for arm64, tested]
    runner_pc[ubuntu-24.04 runner: PC image and disk file]
    runner_pi[ubuntu-24.04-arm runner: Pi image and disk file]
    registry[(Container registry, public: media-worker, worker-os-pc, worker-os-pi)]
    releases[(Release per published image, public: worker-os-pc.img.xz, worker-os-pi.img.xz)]
    artefact[(A pull request's artifacts: both disk files, 7 days)]
  end
  subgraph computer[Anyone's computer: Windows, Mac or Linux]
    imager[Raspberry Pi Imager, balenaEtcher, Rufus or dd]
    script[Linux only: tools/scripts/worker-disk.sh]
    vm[The PC image as a virtual machine]
  end
  subgraph devpc[A developer's own PC, tests only]
    pc[PC: worker-os-pc, worker stopped]
  end
  subgraph google[Google Cloud, London]
    enrolsvc[Cloud Run: worker-enrol]
    signersvc[Cloud Run: cert-signer]
  end
  subgraph church[Church]
    pi[Raspberry Pi 4: worker-os-pi on a card or USB SSD, worker running]
  end
  worker_amd -- one index for both --> registry
  worker_arm -- one index for both --> registry
  registry -- worker digest --> runner_pc
  registry -- worker digest --> runner_pi
  runner_pc --> registry
  runner_pi --> registry
  runner_pc --> releases
  runner_pi --> releases
  runner_pc --> artefact
  runner_pi --> artefact
  releases --> imager
  registry --> script
  script -- disk file --> imager
  imager -- writes --> pi
  imager -- writes --> pc
  registry --> pc
  registry --> pi
  registry --> vm
  pc --> enrolsvc
  pi --> enrolsvc
  pc --> signersvc
  pi --> signersvc
```

## A disk file becomes a running machine

The Pi's way; a PC's is the same without the start files and U-Boot. Nothing secret is in a disk
file (CWA-12, CWA-19). With a network cable, nothing is typed on the machine; for Wi-Fi, one network
is set up at its console first ("Set up Wi-Fi").

```mermaid
sequenceDiagram
  participant CI as GitHub Actions (Arm runner)
  participant Rel as GitHub releases
  participant Dev as Anyone's computer
  participant Card as Card or USB SSD
  participant Pi as Raspberry Pi 4
  participant Reg as Container registry
  participant NTP as NTP pool
  CI->>CI: build the Pi image
  CI->>CI: worker-disk.sh: bootc install to a file, copy the start files, compress
  CI->>Rel: worker-os-pi.img.xz in a pre-release
  Rel->>Dev: download worker-os-pi.img.xz
  Dev->>Card: Raspberry Pi Imager (or balenaEtcher, Rufus, dd) writes it
  Dev->>Pi: card in, network and power plugged
  Pi->>Card: firmware reads config.txt, starts U-Boot (rpi-u-boot.bin)
  Pi->>Card: U-Boot starts GRUB the EFI way, GRUB starts Fedora
  Pi->>Pi: firewall up before the network; watchdog on; last partition grows to fill the card
  Pi->>NTP: chronyd asks the time
  NTP-->>Pi: clock stepped; time-sync.target reached
  Pi->>Pi: names itself cw-<card address>, makes its machine key (kept in /var)
  Pi->>Pi: root prompt on the screen, in a large font, under its name, key and OpenTofu line
  Pi->>Reg: at the next quarter hour, the first update check (next section)
  Pi->>Pi: asks to enrol every 5 minutes ("Enrolment")
```

## A machine takes a new image

Every machine takes a new image at its next check; no machine goes first (CWA-15). A merge reaches
the media worker the same way: the system image names the worker image by digest, so the two
arrive together and the worker never updates on its own (CWA-13).

```mermaid
sequenceDiagram
  participant Dev as Developer
  participant CI as GitHub Actions
  participant Reg as Container registry
  participant M as Worker machine
  participant W as Media worker (container)
  participant G as Google (Pub/Sub, writer)
  Dev->>CI: merge to main, touching the worker or the system
  opt the worker image's inputs changed
    CI->>CI: build the worker image on an amd64 and an arm64 runner, test each
    CI->>Reg: push both, then one index: media-worker sha-<commit> and dev
  end
  CI->>CI: build the PC and Pi images naming the worker index by digest (or the current dev digest)
  CI->>CI: make both disk files, with the worker image in them
  CI->>Reg: push worker-os-pc and worker-os-pi: the commit tag
  CI->>CI: publish both disk files as a pre-release
  CI->>Reg: move worker-os-pc's and worker-os-pi's dev to the released images
  Note over M: timer fires every 15 minutes, on the quarter hour
  M->>M: wait for the network and a set clock
  M->>Reg: what is behind the dev tag?
  Reg-->>M: digest
  alt same digest as running
    M->>M: nothing to do
  else new digest
    M->>Reg: download the changed layers
    M->>Reg: download the worker image the new system names (bootc's bound images)
    M->>M: stage the new image beside the running one
    M->>W: stop (shutdown)
    M->>M: restart into the new image; the old one stays in the boot menu
    M->>M: image cleanup: remove program images the new system does not name
    alt the Pi (enrolled)
      M->>W: start the worker image the system names, transcription on
      W->>G: pull media and transcribe jobs, answer the writer
    else a PC
      M->>M: worker stays stopped until a person starts it
    end
  end
```

### When an update does not apply

`sudo bootc status` shows what runs ("Booted image" and its "Version") and what waits for the next
restart ("Staged image"). An update that downloaded but did not apply shows the old version as
booted. `journalctl -b -1 -u ostree-finalize-staged` shows why, from the start before.

| What you see                                                                                                                                                  | Means, and what to do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `error: Remounting /boot read-write: Invalid argument` from `ostree-finalize-staged`; the machine restarts every 15 minutes and comes back on the old version | The machine runs an image from before the mask: `systemctl is-enabled boot.automount` says `generated`, not `masked`. systemd puts an automount for the unused EFI partition on `/boot`; it lets go 2 minutes after `/boot` was last used, and then the step that writes the new image's boot entry at shutdown fails. That step runs from the old image, so a newer image cannot fix it by itself. At the machine's console or shell, run `sudo systemctl stop boot.automount && sudo systemctl start boot.mount`: the first takes the automount away until the next restart (and `/boot` with it), the second puts `/boot` back, and the next check, within 15 minutes, then applies the update. Both are needed: with `/boot` missing, the check fails with the same error. Writing the disk file again also works, but gives the machine a new key, so its OpenTofu line must be replaced ("Enrolment"). |

## The media worker

Both images carry the media worker; only the Pi runs it by itself (CWA-44). It is one container,
`media-worker`, from the worker image (`apps/media-worker/image/`, CWA-31): the worker and Dapr's
sidecar together, with ffmpeg and the speech recogniser, so it can take every kind of media job.
The job rules, its log lines and its failure codes are in `docs/runbooks/media.md`; this section is
how it runs on a worker machine.

| Machine                                        | At power-on                                       | Transcription (TC9)          |
| ---------------------------------------------- | ------------------------------------------------- | ---------------------------- |
| Raspberry Pi (`worker-os-pi`)                  | starts once the machine is enrolled, and stays on | on                           |
| PC (`worker-os-pc`), also as a virtual machine | stays stopped: takes no media or transcribe jobs  | off, when a person starts it |

How it is put together:

- `/usr/share/containers/systemd/media-worker.container` (a Quadlet file, so systemd's unit is
  `media-worker.service`) names the worker image by digest. That file is also a bootc bound
  image (`/usr/lib/bootc/bound-images.d/`): an update downloads the image before the machine
  restarts into the new system, into bootc's own store (`/usr/lib/bootc/storage`), and the unit
  never pulls. A disk file holds it already: the disk script has bootc pull it from the registry
  into the disk's store, the same way.
- The name is the digest of the worker's multi-platform index, the same for both machines; the
  pull takes the machine's own platform, and Podman finds the image by that name afterwards.
  bootc cannot copy an image named by digest out of a Podman store
  (`bootc install --bound-images stored`): the copy refuses with "Digest of source image's manifest would not
  match destination reference", or, for a platform's own digest, "would require changing layer
  representation". That is why the disk script pulls (`tools/scripts/worker-bound-images.sh`).
- On the Pi, `media-worker.path` starts it, through `media-worker-start.service`, once enrolment has
  written `/var/lib/worker-identity/environment`. A PC's image does not enable that path. The path never
  names the worker's own unit: systemd would then start a stopped worker again at once.
- Before each start, the unit waits for the clock check and refuses to go on when the
  clock is not set. Then `/usr/libexec/worker-os/media-worker-prepare` (as root) refuses without an
  enrolment and an in-date certificate, and copies only the worker certificate and its
  key from the certificate agent's folder into `/run/media-worker/identity`, in memory. It reads
  them as the agent's account and never through a symlink, so that account can never make root
  copy a file it could not read itself. It writes the worker's settings from what the machine
  learned at enrolment (project, service account, the result writer's address) and the image's
  `/usr/lib/worker-os/media-worker/<environment>.env` (Bunny library, Secret Manager and Axiom
  names; nothing secret).
- The agent renews the certificate every 6 hours; `media-worker-identity.path` copies each new one
  at once. The worker only reads it (`IDENTITY_RENEWAL=agent`): two renewers of one certificate
  would refuse each other.
- The container runs as the `media-worker` account, read-only, with no capabilities, on the
  machine's network (the worker and Dapr listen on 127.0.0.1 only). A job's files live in a 1.5 GB
  memory folder, never on disk. The recogniser runs as a child process with no network (its own
  empty network namespace) and none of the worker's settings. Job send-back counts are kept in
  `/var/lib/media-worker`. The container may use up to 90% of the machine's memory; it is slowed
  from 80%, and stopped before the agent or the shell in a shortage.
- A worker that stops, or fails while starting, starts again a minute later, for as long as it takes.
  A clock that is not set counts as a failed start, on both machines. `systemctl stop media-worker`
  ends the tries too.

The commands, at the machine's console or through `tools/scripts/worker-shell.sh <machine> '<command>'`:

| To                                     | Run                                                                                                                                                                                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See whether it runs                    | `systemctl status media-worker`                                                                                                                                                                                                                                       |
| Read its log                           | `journalctl -u media-worker -n 50`: the start-up lines, then one JSON line per job (also in Axiom, `['service.name'] == "media-worker"`)                                                                                                                              |
| See whether transcription is on        | `journalctl -u media-worker -g transcription -n 5`: "transcription on" or "off" at each start, and the worker's `started` line with `code: transcription_on` or `transcription_off`                                                                                   |
| Start it on a PC (transcription off)   | `sudo systemctl start media-worker`. It runs until stopped or until the next restart; the machine must be enrolled                                                                                                                                                    |
| Turn transcription on and (re)start it | `sudo mkdir -p /run/systemd/system/media-worker.service.d && printf '[Service]\nEnvironment=TRANSCRIBE_ENABLED=true\n' \| sudo tee /run/systemd/system/media-worker.service.d/transcribe.conf && sudo systemctl daemon-reload && sudo systemctl restart media-worker` |
| Back to the image's default            | `sudo rm /run/systemd/system/media-worker.service.d/transcribe.conf && sudo systemctl daemon-reload && sudo systemctl restart media-worker` (a restart of the machine also does it: `/run` is in memory)                                                              |
| Restart it                             | `sudo systemctl restart media-worker`                                                                                                                                                                                                                                 |
| Stop it (both machines)                | `sudo systemctl stop media-worker`. The Pi starts it again at its next restart; a PC stays stopped                                                                                                                                                                    |

On the Pi, the same "transcription on" command with `false` turns it off until the next restart.
While a PC's worker runs with transcription on, it and the Pi share transcribe jobs, first come
first served: to reproduce a bug on the PC with a given job, stop the Pi's worker first.

### When the worker does not run

| What you see                                                                                     | Means, and what to do                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `systemctl status media-worker` says "inactive (dead)" on a PC                                   | As it should be (CWA-44); start it by hand above.                                                                                                                                        |
| "media-worker: the clock is not set yet" every minute                                            | The machine cannot set its clock ("What is built", Clock). The worker starts by itself within a minute of the clock being set.                                                           |
| "media-worker: not enrolled yet" every minute                                                    | Not enrolled ("Enrolment"). It starts by itself within a minute of enrolment.                                                                                                            |
| "media-worker: the certificate is out of date"                                                   | The machine was off longer than the certificate lasts; the agent enrols again by itself (`journalctl -u worker-identity`), and the worker starts within a minute after.                  |
| "media-worker: refusing /var/lib/worker-identity/…: not a regular file owned by worker-identity" | Something other than the agent changed its folder. Do not fix the file by hand: write the disk file again and enrol again (CWA-12).                                                      |
| "this image has no media worker settings for prod"                                               | Only dev has settings in the image so far.                                                                                                                                               |
| podman says the image is not known                                                               | bootc did not put the worker image in its store. `sudo podman --storage-opt=additionalimagestore=/usr/lib/bootc/storage images` lists what it holds; the next update downloads it again. |
| The worker stops during start-up, before its `started` line                                      | Its `stopped` line says why: `code` names a wrong setting or what the worker was doing; `error`, `http` and `detail` (the Google service) describe a failure that isn't ours.            |

## Program images are removed when unused

A machine keeps only the program images it runs (REQ-DIR-037, still marked planned). Of its two
parts, removing what an update stopped using is built; removing a test's images when the test
ends is not, so a test image stays until the next start. At every start, so after every
update, `worker-os-image-cleanup.service` (`/usr/libexec/worker-os/image-cleanup`) removes every
image in root's Podman store that the running system does not name in
`/usr/lib/bootc/bound-images.d/`, such as a test image pulled by hand. It leaves alone:

- the images the system names, even where their unit does not run (a PC keeps its worker image);
- bootc's own store, where the bound images live (bootc removes the ones no system needs);
- an image a container still uses;
- the system images, current and previous, which are not Podman images.

`journalctl -u worker-os-image-cleanup -b` shows each image it removed or kept, by name and size,
and the count. A test image pulled by hand on a machine therefore goes at its next restart; keep it
running only for the test. On the Pi `cw-dca632b89841` this removes the hand-made test images
`localhost/tmt:parakeet` and `docker.io/library/python:3.12-slim` at its first start in an image
with the media worker.

## Build the images on your machine

These images use Podman, where the rest of the repository uses Docker, because bootc reads images
from Podman's store (containers-storage) and checks signatures through the same tools. Build as root
(`sudo podman`), so the image is in the store that `bootc install` reads (Fedora and Arch: the
`podman` package). The Pi image builds under emulation on a PC; register it once per boot:

Each system image names a worker image (`MEDIA_WORKER_IMAGE`): the published one by its digest,
or a local build named `localhost/media-worker:<tag>`. The build refuses anything else. To name the
published one:

```bash
pnpm nx run worker-agent:image-file    # the certificate agent the image copies
worker="ghcr.io/he-is-real/media-worker@sha256:$(skopeo inspect --raw docker://ghcr.io/he-is-real/media-worker:dev | sha256sum | cut -d' ' -f1)"
sudo podman run --privileged --rm docker.io/tonistiigi/binfmt --install arm64
sudo podman build --platform linux/amd64 --build-arg MEDIA_WORKER_IMAGE="$worker" \
  -f infra/worker-os/Containerfile -t localhost/worker-os-pc infra/worker-os
sudo podman build --platform linux/arm64 --build-arg MEDIA_WORKER_IMAGE="$worker" \
  -f infra/worker-os/Containerfile -t localhost/worker-os-pi infra/worker-os
sudo podman run --rm --platform linux/arm64 localhost/worker-os-pi ls /usr/lib/worker-os/pi-boot
```

To try a change to the worker, build the worker image first, test it as CI does, and name it
instead. For a local worker, the disk script has `bootc install` copy it from root's Podman store
(`--bound-images stored`; a name by tag copies, unlike one by digest), so copy it there:

```bash
pnpm nx run media-worker:prune
podman build -f apps/media-worker/image/Containerfile -t localhost/media-worker:test apps/media-worker
apps/media-worker/recogniser/smoke-test.sh localhost/media-worker:test
MEDIA_WORKER_IMAGE=localhost/media-worker:test pnpm nx run media-worker:image-test
podman save localhost/media-worker:test | sudo podman load
sudo podman build --platform linux/amd64 --build-arg MEDIA_WORKER_IMAGE=localhost/media-worker:test \
  -f infra/worker-os/Containerfile -t localhost/worker-os-pc infra/worker-os
```

A machine installed from such an image runs the local worker image until its first update, which
brings the published one. The worker image is about 1.8 GB.

The build ends with `bootc container lint`, after checks that the worker's unit is well formed and
that `media-worker-prepare` refuses a symlink or a file of another owner in the agent's folder
(`infra/worker-os/checks/`). Once the base is downloaded, the PC image takes under a
minute and the Pi image about 2 minutes. Each is about 3.5 GB unpacked.

## Run the PC image as a virtual machine

The same image runs as a virtual machine (CWA-25). Install it to a file, then start the file with
QEMU and UEFI firmware (Fedora: `qemu-system-x86-core edk2-ovmf`). Needs about 8 GB of free disk.
`--bound-images pull` below has bootc pull the worker image the system names from the registry.
For a system that names a local worker (`localhost/media-worker:<tag>`), give
`--bound-images stored` instead, with that worker in root's Podman store as above. The disk script
picks the right one by itself. The virtual machine is a PC: its worker stays stopped until you start
it ("The media worker").
Run it from the checkout's root: the disk, firmware settings and shell socket go in
`tmp/worker-os-vm/`, which git ignores.

```bash
mkdir -p tmp/worker-os-vm && cd tmp/worker-os-vm    # git ignores tmp/
truncate -s 8G pc.img
loop=$(sudo losetup -fP --show pc.img)
sudo podman run --rm --privileged --pid=host --security-opt label=type:unconfined_t \
  -v /dev:/dev -v /run/udev:/run/udev:ro -v /var/lib/containers:/var/lib/containers \
  localhost/worker-os-pc bootc install to-disk --wipe --generic-image \
  --target-imgref ghcr.io/he-is-real/worker-os-pc:dev --bound-images pull \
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
`shell.sock` (`socat - UNIX-CONNECT:shell.sock`), because only the screen's console logs in by
itself and `-nographic` has no screen. `i6300esb` gives the virtual machine a watchdog.

To see the screen's console instead, in a QEMU window that logs in as root by itself, make the disk
with the disk script (no test `--karg` lines) and give QEMU a screen. Also from the checkout's
root:

```bash
mkdir -p tmp/worker-os-vm && rm -f tmp/worker-os-vm/pc.img
tools/scripts/worker-disk.sh --target pc --source localhost/worker-os-pc --output tmp/worker-os-vm/pc.img
cd tmp/worker-os-vm
cp /usr/share/edk2/ovmf/OVMF_VARS.fd vars.fd
qemu-system-x86_64 -enable-kvm -m 2048 -smp 2 -machine q35 -vga none -device VGA \
  -drive if=pflash,format=raw,readonly=on,file=/usr/share/edk2/ovmf/OVMF_CODE.fd \
  -drive if=pflash,format=raw,file=vars.fd -drive file=pc.img,format=raw,if=virtio \
  -netdev user,id=n0 -device virtio-net-pci,netdev=n0 -device i6300esb
```

The script refuses to replace an existing `pc.img`, hence the `rm -f`. On Arch the firmware files
are `/usr/share/edk2/x64/OVMF_CODE.4m.fd` and `OVMF_VARS.4m.fd`.

## Get a disk file

Each image published from main has a public pre-release on the repository's releases page,
<https://github.com/He-Is-Real/monorepo/releases>, named `worker-os-<date>-<commit>`, with two files:

| File                  | For                                                |
| --------------------- | -------------------------------------------------- |
| `worker-os-pc.img.xz` | a developer's own 64-bit Intel or AMD PC (SFD-9)   |
| `worker-os-pi.img.xz` | a Raspberry Pi 4 Model B's microSD card or USB SSD |

Take the newest. Its notes name the image digests it was built from. No sign-in is needed; on the
command line:

```bash
gh release list -R He-Is-Real/monorepo -L 5
gh release download <tag> -R He-Is-Real/monorepo -p worker-os-pi.img.xz -D /var/tmp
```

To test a pull request's changes to the operating system before they merge, take the files from
that pull request's run of "Worker OS" instead (GitHub sign-in needed; kept 7 days). Use them only
for testing: anyone can open a pull request. Those files carry the published dev worker, not the
worker the pull request built, so they cannot test a change to the worker: for that, build the
disk file on your machine from a local worker ("Build the images on your machine", then "Make a
disk file").

```bash
gh run list -R He-Is-Real/monorepo --workflow worker-os.yml --branch <branch> -L 5
gh run download <run id> -R He-Is-Real/monorepo -n worker-os-pi-disk-pull-request -D /var/tmp
```

## Write a disk file

Any disk imager writes a disk file, on Windows, Mac or Linux. Each reads the `.xz` file as it is.
Writing erases the whole card, stick or disk.

- Raspberry Pi Imager: "Choose OS", "Use custom", pick the file; "Choose storage", pick the card;
  "Next", and answer "No" to custom settings: the image takes none.
- balenaEtcher: "Flash from file", "Select target", "Flash!".
- Rufus (Windows): pick the device, "SELECT" the file, "START".
- dd on Linux, after finding the device with `lsblk -o NAME,SIZE,TRAN,RM,MODEL`:

  ```bash
  xzcat /var/tmp/worker-os-pi.img.xz | sudo dd of=/dev/sdX bs=4M conv=fsync status=progress
  ```

Then put the card in the Pi, or start the PC from the disk, with network and power plugged in.
Whatever was written, the machine then follows its image's dev tag on the registry. A Pi's start
files on the card stay as written until the card is written again (CWA-30).

## Make a disk file

On Linux, `tools/scripts/worker-disk.sh` makes a disk file from any image: the dev tag on the
registry, any other registry reference, or a local build in root's Podman store (a name starting
with `localhost/`). It needs rootful Podman (`sudo podman`), `losetup` and `xz`. It writes only
the new file, through a loop device it makes and removes itself, and never writes a disk. The
installed machine follows the target's dev tag, whatever image it was made from.

```bash
tools/scripts/worker-disk.sh --target pc                       # worker-os-pc.img.xz from the dev tag
tools/scripts/worker-disk.sh --target pi --source localhost/worker-os-pi --output /var/tmp/pi.img.xz
```

The machine running it must have the target's processor: bootc cannot install an image under
emulation (it enters other mount namespaces, which the emulator refuses). So a Pi's file is made on
an Arm computer, as CI does on its Arm runner, and a PC's on an Intel or AMD one. On a PC, download
the Pi's file instead ("Get a disk file").

The script makes an 8 GiB file, runs `bootc install to-disk --wipe --generic-image` inside the
image against it (with `--bound-images pull` when the system names the worker on the registry, so
bootc pulls it into the disk; `stored` for a local worker, copied from root's store), copies the Pi's start files onto the first partition for a Pi, and compresses it
with `xz -T0`. An `--output` ending in `.img` leaves it uncompressed, for a virtual machine.

## Beside another system on the same stick

A worked example: on 7 December 2026 the PC image was put by hand on a USB stick that already
started another system (an Arch Linux install medium with systemd-boot on its own FAT EFI
partition) and had an empty exFAT partition. Afterwards the stick's boot menu offered "Worker OS
(PC)" first and the other system's entries after it. It is not the usual way to make a machine
(that is "Write a disk file"); use it when the stick must keep its other system.

The PC image's disk file has three partitions: 1 MiB for BIOS start, 512 MiB EFI (FAT) and the root
(XFS, holding `/boot` too). GRUB, in the EFI partition's `EFI/fedora/`, finds the root by its file
system UUID, written in `EFI/fedora/bootuuid.cfg`. So the root partition is copied whole, keeping
its UUID, and `EFI/fedora/` is copied beside the other system's files.

1. Make room: shrink the empty exFAT partition, leaving free space at the end of the stick, more
   than the root partition's 7.5 GiB. Linux has no tool that shrinks exFAT, but an empty one can be
   deleted and made again smaller with `sfdisk`, then `mkfs.exfat`.
2. Make the PC disk uncompressed in a temporary 8 GiB file and attach it:

   ```bash
   tools/scripts/worker-disk.sh --target pc --output /var/tmp/pc.img
   loop=$(sudo losetup -fP --show /var/tmp/pc.img)
   ```

3. Add a partition in the free space (`sdX` is the stick, `sdX4` the new partition here) and copy
   the root partition into it:

   ```bash
   echo ',,L' | sudo sfdisk --append /dev/sdX
   sudo dd if="${loop}p3" of=/dev/sdX4 bs=4M conv=fsync status=progress
   ```

4. Copy `EFI/fedora/` from the temporary EFI partition into the other system's EFI partition (`sdX2`
   here). Leave its `EFI/BOOT/` alone: that is how the firmware starts the other system's
   systemd-boot.

   ```bash
   sudo mkdir -p /mnt/tmp-esp /mnt/stick-esp
   sudo mount "${loop}p2" /mnt/tmp-esp
   sudo mount /dev/sdX2 /mnt/stick-esp
   sudo cp -r /mnt/tmp-esp/EFI/fedora /mnt/stick-esp/EFI/
   sudo umount /mnt/tmp-esp
   ```

5. Detach the temporary file before mounting the copy. XFS refuses to mount a second file system
   with the same UUID while the first is attached; either detach first, as here, or mount with
   `-o nouuid`. Then grow the copy's file system to fill its partition:

   ```bash
   sudo losetup -d "$loop" && rm /var/tmp/pc.img
   sudo mkdir -p /mnt/root && sudo mount /dev/sdX4 /mnt/root
   sudo xfs_growfs /mnt/root && sudo umount /mnt/root
   ```

6. Add a systemd-boot entry for Fedora's shim and make it the default:

   ```bash
   printf 'title Worker OS (PC)\nefi /EFI/fedora/shimx64.efi\n' | sudo tee /mnt/stick-esp/loader/entries/worker-os.conf
   sudo sed -i 's/^default .*/default worker-os.conf/' /mnt/stick-esp/loader/loader.conf
   grep -q '^default ' /mnt/stick-esp/loader/loader.conf || echo 'default worker-os.conf' | sudo tee -a /mnt/stick-esp/loader/loader.conf
   sudo umount /mnt/stick-esp
   ```

Secure Boot must be off on the PC that starts from the stick: the other system's systemd-boot is
not signed, so with Secure Boot on the firmware refuses it before it can start Fedora's shim.

## What the screen shows at first start

A PC shows its firmware's logo, perhaps GRUB's menu for a moment, then steps 4 and 5 below. A Pi:

1. A rainbow square for a moment: the Pi's own firmware has started from the card.
2. U-Boot's text, ending in a countdown ("Hit any key to stop autoboot").
3. Perhaps GRUB's menu for a moment, with one Fedora Linux 45 entry chosen by itself (Fedora often
   hides it).
4. Fedora's start messages in small text. Meanwhile the root partition grows to fill the card or
   disk, which shows no message on the screen.
5. The screen clears and the text turns large (about 50 columns by 15 lines on the Pi's 800 by
   480 screen): Fedora's welcome lines, the machine's OpenTofu line, name, key fingerprint,
   enrolment and how to see the QR code ("Enrolment"), then a root prompt such as `[root@fedora ~]#`, with no login asked.
   The system is up, and you can type commands as root. Typing `exit` brings a fresh root prompt
   and shows the enrolment again, brought up to date.

If the screen stays black and the green light blinks in a repeating pattern, the Pi's boot program
(its EEPROM) may be older than September 2020 and unable to start from this card's partition table:
update it with Raspberry Pi Imager ("Misc utility images", "Bootloader"), then try again.

## Set up Wi-Fi

At the machine's root prompt, either open the menu tool and choose "Activate a connection":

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
image updates keep, so the machine joins it again at every start. If no line of type `wifi` appears, the Wi-Fi chip did not
start: on a Pi, `dmesg | grep brcmfmac` shows why; on a PC, the card may need firmware the image
does not have.

## Enrolment

A machine becomes a worker when its name and key are in OpenTofu, and only a person puts them
there (CWA-23). Nothing secret is on the disk file (CWA-19), and no TPM is used (CWA-17).

**What the machine does by itself** (`apps/worker-agent`, units `worker-identity-prepare` and
`worker-identity`):

1. At first start it names itself `cw-` and its wired network card's address without colons, for
   example `cw-3c970e1f22a4` (CWA-8h), and makes its machine key (EC P-256). Both are kept in
   `/var/lib/worker-identity`, which image updates keep; writing the disk file again gives the
   same name and a new key.
2. At every login, the screen console shows the machine's OpenTofu line, the name, the key's
   fingerprint (the first 32 hex digits of its SHA-256) and whether it is enrolled (CWA-8q).
   `worker-identity` at the console shows it again; `exit` brings a fresh prompt with it brought
   up to date. For a QR code of the line, press Ctrl and minus (small text), then type
   `worker-identity qr`: it clears the screen and shows the code alone, with the name and key
   under it. The code is 53 columns by 27 lines, too big for the large text on the Pi's 800 by 480
   screen (50 by 15) but not for the small (100 by 30); in the large text the command says so
   instead. Ctrl and plus makes the text large again.
3. Every 5 minutes it asks `worker-enrol` for a certificate: name, key, the time, and a signature
   with the machine key over the environment, name and time. Until its line is applied, it is
   refused, and asks again.
4. Once admitted, it gets a 24-hour certificate and its environment (`dev`), written to
   `/var/lib/worker-identity/environment` (CWA-24). It then renews every 6 hours through
   `cert-signer` with a new key each time, as the media worker does (CWA-8b;
   docs/runbooks/media.md, "Worker identity"). The certificate lets it get Google tokens as
   `media-worker`.
5. If the certificate runs out (a power cut longer than a day, or renewals refused), it enrols
   again by itself, the same way.

**Add a machine** (the only step a person takes after writing the disk file):

1. On a developer's machine, list the machines that asked and were refused:
   `tools/scripts/worker-pending.sh` (last 7 days; `--days 30` at most). Each entry shows the
   name, the key fingerprint and when it last asked.
2. At the machine, check its screen shows the same name and fingerprint. Anyone on the internet
   can make a refusal appear in that list, so never add a line for a machine you have not matched
   (CWA-8q).
3. Scan the QR code on its screen (`worker-identity qr`, above) with a phone; it holds the whole
   line, for example `"cw-3c970e1f22a4" = { public_key = "MFkwEwYHKo…" }`. Add that line under
   `worker_identity.machines` in `infra/terraform/live/dev/gcp/main.tf` and merge it; the merge
   applies it to dev.
4. Within 5 minutes the machine enrols; `exit` at its console shows "Enrolled in dev."

**Remove a machine** (CWA-20): take its line out and apply. It gets no new certificate, its
renewals are refused at once, and Google refuses its current certificate for new tokens; nothing
else needs doing.

**Close the door** (WES-5): when a budget email arrives and `worker-enrol` is being flooded.
Each address may try 10 times a minute and only its first refusal each minute is logged
(REQ-LIM-030, REQ-LIM-031), but many addresses at once still cost Cloud Run time.

1. Check it is the enrol service: the limit's lines name its group,
   `gcloud logging read 'jsonPayload.rate_limit.group="enrolments"' --project heisreal-dev --freshness 1h --limit 20`,
   and Cloud Run's request count for `worker-enrol` in the console (reading is fine).
2. In `infra/terraform/live/dev/gcp/main.tf`, add `enrol_open = false` to the `worker_identity`
   block. Plan and read it: `tools/scripts/tf.sh gcp plan` changes only `worker_enrol`'s
   `ingress` to `INGRESS_TRAFFIC_INTERNAL_ONLY`. Apply it from a developer's machine
   (`tools/scripts/tf.sh gcp apply`), then merge the same change so main matches dev.
3. Google's front end now turns every internet request away before it reaches the service. No
   machine can enrol meanwhile; machines already enrolled keep renewing through `cert-signer`,
   which this does not touch.

To reopen, take the `enrol_open` line out, apply and merge. A waiting machine enrols on its next
try, within 5 minutes.

**If something is wrong:**

| What you see                                            | Means, and what to do                                                                                                                                                                                    |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Not added yet" for longer than 5 minutes after apply   | The line's key is not this machine's (the machine was written again, so it has a new key): `worker-pending.sh` lists it again with the new fingerprint; replace the line with the one now on its screen. |
| "Cannot reach the enrol service"                        | No network, or the clock is not set (CWA-28). `nmcli device status`, then `journalctl -u worker-identity`.                                                                                               |
| Renewals refused (`identity_renewal_failed` in the log) | Another copy of the machine key enrolled, and its certificate became the newest. Write the machine's disk file again, and replace its line with the new one.                                             |
| Nothing on the screen                                   | `journalctl -u worker-identity-prepare`: a machine with no wired network card cannot name itself.                                                                                                        |

The agent's log is one JSON line per event in the journal: `journalctl -u worker-identity`
(`enrolment_waiting`, `enrolled`, `enrolment_failed`, `identity_renewed`,
`identity_renewal_failed`, `certificate_expired`). It never holds a key or a certificate.
`worker-enrol`'s refusals are in Cloud Logging and Axiom with the machine's name and its key's
SHA-256 (`step: "enrolment_refused"`, `reason`).

The enrol route is `POST /v1/enrolments` on `worker-enrol` (Cloud Run, London, open to the
internet, one copy at most, 10 tries a minute per address; `libs/contracts/openapi/worker-enrol.yaml`; WES-1, WES-2, WES-5). It signs
with the same Cloud KMS key as `cert-signer` and records the certificate as the machine's newest
in the same bucket, so a copied key that enrols elsewhere makes the real machine's next renewal
fail. Each signed request is good once. The addresses and the authority's certificate a machine
uses are in the image, in
`infra/worker-os/rootfs/usr/lib/worker-identity/environments/dev.json` (all public).

```mermaid
sequenceDiagram
  participant M as Worker machine
  participant P as A person
  participant E as worker-enrol
  participant K as Cloud KMS (worker-ca)
  participant R as Records bucket
  participant S as cert-signer
  participant G as Google token service
  M->>M: first start: name cw-<card address>, make machine key, screen shows name, key and line
  loop every 5 minutes until listed
    M->>E: name, public key, time, signature
    E-->>M: 403 enrolment_refused (logged: name, key SHA-256)
  end
  P->>P: worker-pending.sh lists the name and fingerprint
  P->>M: match the screen, scan the QR code (worker-identity qr)
  P->>P: add the line to OpenTofu, merge, apply
  M->>E: name, public key, time, signature
  E->>K: sign a 24-hour certificate
  E->>R: record it as the machine's newest
  E-->>M: 201 certificate, environment dev, renew every 6 hours
  M->>M: write /var/lib/worker-identity/environment
  loop every 6 hours
    M->>G: certificate (mTLS): token as media-worker
    M->>S: new key, signed with the current one
    S->>K: sign
    S->>R: newest is now this one
    S-->>M: new certificate
  end
  Note over M: certificate expired (long power cut): enrol again, from the top
```

### Try enrolment in a virtual machine

Make a disk with the screen console ("Run the PC image as a virtual machine"), with this image's
agent built in (`pnpm nx run worker-agent:image-file` before `podman build`). Give each test
machine its own network card address, which becomes its name: add
`,mac=52:54:00:xx:xx:xx` to `-device virtio-net-pci,netdev=n0`. It is refused until its line is
applied. For a test, `WORKER_IDENTITY_RENEW_HOURS` in a drop-in for `worker-identity.service`
(under `/run/systemd/system`, gone at the next start) makes it renew sooner; take the test line
out of OpenTofu and apply again afterwards.

## Shell

A developer, or an agent working for Joel, opens a shell on a dev worker machine with one
command, from their developer's machine, and can update and fix it without Joel in the loop
(CWA-21). It goes through a Cloudflare tunnel the machine opens outwards, so the church network
is not changed (CWA-22).

```bash
tools/scripts/worker-shell.sh joel-pc                       # an interactive shell as developer
tools/scripts/worker-shell.sh joel-pc 'sudo bootc status'   # one command; its output and exit code
```

With a command, nothing waits for a person: no terminal, no questions, and the command's exit code
comes back. That is how agents use it. `sudo` needs no password (CWA-8k): a change by hand is not
meant to last, and a machine nobody is sure about is installed again (CWA-12). **In production an
agent opens a shell only when a person asked for it** (as for the media resend, CWA-33).

What you need on your developer's machine (CWA-8m): gcloud signed in with an account in the gcp
root's `shell_signer.callers`, `mise install`, OpenSSH, and the Cloudflare One Client connected
([tooling-and-accounts.md](../tooling-and-accounts.md), "Cloudflare One Client"). The Google
sign-in keeps its usual time limit (CWA-8n).

### How a shell opens

```mermaid
sequenceDiagram
  participant S as worker-shell.sh (developer's machine)
  participant G as Google (gcloud sign-in, Cloud Run)
  participant Sig as shell-signer
  participant K as Cloud KMS shell-ca
  participant T as OpenTofu state (gcp root)
  participant C as Cloudflare
  participant CF as cloudflared (machine)
  participant D as sshd (machine, 127.0.0.1)
  S->>T: the machine's line: private address, its own public key
  S->>S: throwaway Ed25519 key, in a private temporary folder
  S->>G: POST /v1/ssh-certificates { publicKey }, with your ID token
  G->>G: run.invoker? (else refused before our code)
  G->>Sig: the request, the token's signature removed
  Sig->>Sig: your email on the list? one Ed25519 key?
  Sig->>K: sign the certificate (SHA-256)
  K-->>Sig: signature
  Sig->>Sig: signature matches shell-ca's public key? (else a server error, no certificate)
  Sig->>Sig: log email, environment, serial, expiry
  Sig-->>S: 201 certificate (10 minutes, principal developer, key id = your email)
  S->>C: ssh to 10.213.x.y through the Cloudflare One Client
  C->>CF: down the machine's tunnel
  CF->>D: the machine hands 10.213.0.0/16 port 22 to 127.0.0.1:22
  D-->>S: host key = the machine's own key (else the script refuses)
  S->>D: the certificate and proof of the throwaway key
  D->>D: signed by this environment's shell-ca, in date, principal developer?
  D->>D: log "Accepted … ID <email> (serial N)"; shell-session logs the session
  D-->>S: the shell, or the command's output and exit code
  S->>S: delete the key and certificate
```

Ten minutes after signing, the certificate opens nothing new; a shell already open stays open.

### How a machine gets its tunnel

```mermaid
sequenceDiagram
  participant Dev as Developer (OpenTofu)
  participant CFAPI as Cloudflare
  participant SM as Secret Manager
  participant M as Worker machine
  Dev->>Dev: the machine's OpenTofu line gets an address in 10.213.0.0/16
  Dev->>CFAPI: tf.sh cloudflare apply: a tunnel, and a route for the address
  Dev->>CFAPI: worker-tunnel-token.sh reads the tunnel's token
  Dev->>SM: … and writes it to worker-tunnel-<machine> (never into state)
  Note over M: enrolled: /var/lib/worker-identity/environment exists
  M->>M: worker-shell.path starts worker-shell.service: sshd and the first token fetch
  M->>SM: certificate → Google token as media-worker → read worker-tunnel-<machine>
  M->>M: keep a copy in /var/lib/worker-shell/tunnel-token (CWA-8a)
  M->>CFAPI: cloudflared opens the tunnel outwards
  Note over M: every hour the token is fetched again; if Google is unreachable or the certificate died, the kept copy is used
```

Any enrolled worker of an environment may read that environment's tunnel tokens: workers share
one Google identity (CWA-8p).

### On the machine

| Part                                                  | What it does                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/etc/ssh/sshd_config.d/30-worker-shell.conf`         | sshd on 127.0.0.1 only; certificates from shell-ca for principal `developer` only; no passwords, keyboard login, keys files, root login or forwarding                                                                                                                        |
| `/usr/lib/worker-os/shell-ca/<env>.pub`               | each environment's shell-ca public half; `shell-ca` (before sshd starts) trusts only the one named in `/var/lib/worker-identity/environment`                                                                                                                                 |
| host key `/var/lib/worker-identity/machine-key.pem`   | the machine's own key from enrolment, whose public half is in its OpenTofu line, so the script can pin it                                                                                                                                                                    |
| account `developer`, `/etc/sudoers.d/worker-shell`    | the one account a certificate logs in as; root with no password                                                                                                                                                                                                              |
| `shell-session`, `/etc/profile.d/worker-shell-log.sh` | log each session (email, serial, session number) and every command typed, also after `sudo -i`                                                                                                                                                                               |
| `/usr/lib/worker-os/shell.nft`                        | hands connections to 10.213.0.0/16 port 22 made on the machine (cloudflared's) to sshd on 127.0.0.1; refuses any other traffic to that range                                                                                                                                 |
| `worker-shell.path`, `worker-shell.service`           | once the environment file exists, start sshd and the first token fetch, then stay on                                                                                                                                                                                         |
| `worker-shell-key.path` and `.service`                | when the machine key is made again, restart sshd, which reads its host key only as it starts; open sessions stay open                                                                                                                                                        |
| `worker-tunnel-token.service` and `.timer`            | fetch the tunnel token with the machine's Google identity and keep a copy; again every hour                                                                                                                                                                                  |
| `worker-tunnel.service`                               | cloudflared, as its own account, with the kept token                                                                                                                                                                                                                         |
| `/usr/lib/worker-os/selinux/worker-os.cil`            | SELinux is enforcing, and sshd may read only files of types it is allowed: this gives the host key and the shell-ca copy sshd's key type (`sshd_key_t`); `shell-ca` relabels both before sshd starts, and a build check proves the policy lets sshd read every file it needs |

sshd and the tunnel start only once enrolment has written `/var/lib/worker-identity/environment`;
sshd also stops at start-up if the image has no shell-ca for that environment, the machine has no
key yet, or the key or the shell-ca copy does not have the SELinux type sshd may read (`sshd_key_t`)
after relabelling. A production machine has no shell until a production shell-ca exists.

### Who did what

Every login and command is in the machine's journal (CWA-8l), with its other logs:

```bash
journalctl -t worker-shell          # sessions: "session 4: shell opened for joel@heisreal.today (serial …)", then each command
journalctl -t sshd-session -g Accepted   # each login: "Accepted publickey for developer … ID <email> (serial N)"
journalctl -t sudo                  # each command run as root through sudo
```

The commands are logged by the shell, so a developer, who is root, could turn that off: it records
what was asked, not a barrier. The kernel's own keystroke recording (pam_tty_audit) was not used:
it records every key pressed, passwords and editing keys included, in hex, and needs the kernel's
audit system switched on and collected.

shell-signer's line for each certificate (who, environment, serial, expiry) is in Cloud Logging and
Axiom, 30 days, like every service ([logs.md](logs.md)): the request event with
`action: "ssh_certificate.issue"`, `user.email` and `ssh_certificate.{environment,serial,valid_before}`.

### Turning it on, in order

1. Joel: turn on Cloudflare Zero Trust's free plan and add the Cloudflare API token
   ([infra/terraform/README.md](../../infra/terraform/README.md), "Cloudflare").
2. Apply bootstrap (the token's secret), then gcp: the shell-ca key and shell-signer. Then
   `tools/scripts/worker-shell.sh ca` and commit the file it writes: the next image trusts
   shell-ca. Set `shell-signer = "main"` in `images.auto.tfvars` after its first Release Images
   build.
3. Give the machine an address in its OpenTofu line, then apply the cloudflare root: its tunnel,
   route and token.
4. Enrol the machine. At its next start (or at once) the shell comes up.
5. On your developer's machine: the Cloudflare One Client, then `worker-shell.sh <machine>`.

### When it doesn't work

| What you see                                                                             | Look at                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Cloud Run refused you (401)` or `(403)`                                                 | Cloud Run's IAM refused before shell-signer ran, so shell-signer's log has no line; only Cloud Run's own request line (`httpRequest.status`) shows it. Your gcloud account (`gcloud config get-value account`) needs run.invoker, which only `shell_signer.callers` (gcp root) gives                                                                                     |
| `shell-signer refused you (403)`                                                         | shell-signer refused (`shell_refused`). Its request line says why in `error.message` and how the identity header arrived in `ssh_certificate.identity_header` (fixed words and counts, never the token): `gcloud logging read 'resource.labels.service_name="shell-signer" AND jsonPayload.event="request"' --project heisreal-dev`                                      |
| `… has no address yet` / `no public key yet`                                             | the machine's OpenTofu line; apply gcp                                                                                                                                                                                                                                                                                                                                   |
| `ssh couldn't connect`                                                                   | `warp-cli --accept-tos status` on your developer's machine; on the machine (at its screen): `systemctl status worker-tunnel worker-tunnel-token sshd`                                                                                                                                                                                                                    |
| `REMOTE HOST IDENTIFICATION HAS CHANGED`                                                 | the machine's key is not the one in its OpenTofu line: a re-installed machine, one whose key was made again, or not ours. Stop; re-enrol it, never skip the check                                                                                                                                                                                                        |
| `Permission denied (publickey)`                                                          | the image trusts another environment's shell-ca, or none yet (`journalctl -u sshd` on the machine)                                                                                                                                                                                                                                                                       |
| `no hostkeys available` in `journalctl -u sshd`, or `has SELinux type …, not sshd_key_t` | SELinux stops sshd reading a file. `ls -Z /var/lib/worker-identity/machine-key.pem /run/worker-shell/shell-ca.pub` should show `sshd_key_t`; `restorecon -v` on the file fixes a wrong one, and `journalctl -b -k -g denied` shows what was refused. Images from before these labels have this on every enrolled machine; the update to a newer image fixes it by itself |

## Not built yet

- Refusing an image that CI did not sign.
- The heartbeat.
- The alert when a machine's renewal is refused because another copy of its key enrolled.
- Health checks that put back the previous image by themselves after a bad update. Until then a bad
  image is put back by choosing the older entry in GRUB's menu, or by writing the disk file again.
- Media worker settings for production: the image has dev's only
  (`/usr/lib/worker-os/media-worker/dev.env`).
