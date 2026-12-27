#!/usr/bin/env bash
# Starts the media worker on this machine against dev (docs/runbooks/media.md, "Media ready"):
# Dapr's sidecar (its Pub/Sub building block only) beside apps/media-worker, both signed in
# as the media-worker Google account with this machine's own certificate (Joel, 2026-11-08):
# nobody's gcloud login, never a Google key file. The worker renews the certificate itself.
#
#   tools/scripts/media-worker.sh
#   tools/scripts/media-worker.sh --check-ffmpeg   # only check node and ffmpeg, then stop
#
# Needs: this machine enrolled once (`tools/scripts/worker-identity.sh enrol <machine>`, again
# only after it was off longer than the certificate lifetime), Dapr's runtime (`mise install`,
# then `dapr init --slim --runtime-version 1.19.1`), ffmpeg 6 or later with libx264 (your system's
# package: it makes audio stories' picture videos), and the repo's packages (`pnpm install`). Stop
# it with Ctrl+C. Settings: IDENTITY_RENEW_HOURS (default 6), WORKER_IDENTITY_DIR, and
# TRANSCRIBE_ENABLED (TC9): off on a PC unless set to `true` by hand, as a fallback or to test or
# reproduce a bug (docs/runbooks/media.md, "Transcription on or off"); only then does this worker
# pull transcribe-jobs, which the always-on Pi takes by default. Transcription also needs Podman 4.3+:
# the speech recogniser is the image RECOGNISER_IMAGE (default the newest from main,
# ghcr.io/he-is-real/media-recogniser:dev), pulled here at each start. A picture
# video's files live in $XDG_RUNTIME_DIR (memory, readable by you only), removed when it stops.
# Keep the machine's automatic time sync on: the certificates and the Google sign-in they give
# are checked against the clock, and a drifting clock makes them look not yet valid or expired.
set -euo pipefail

project=heisreal-dev
region=europe-west2
account="media-worker@$project.iam.gserviceaccount.com"
library=789855 # the dev Stream library (infra/terraform/live/dev/gcp/main.tf)
app_port="${MEDIA_WORKER_APP_PORT:-7341}"
daprd="${DAPRD:-$HOME/.dapr/bin/daprd}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
app="$root/apps/media-worker"

die() {
  echo "media-worker: $*" >&2
  exit 1
}

# Transcription (TC9): off on a PC unless turned on by hand. Dapr gets the transcribe-jobs
# component only when it is on, so a worker with it off can never pull a transcribe job.
transcribe="${TRANSCRIBE_ENABLED:-false}"
case "$transcribe" in
  true) resources=(--resources-path "$app/dapr/components" --resources-path "$app/dapr/transcribe") ;;
  false) resources=(--resources-path "$app/dapr/components") ;;
  *) die "TRANSCRIBE_ENABLED must be true or false" ;;
esac
command -v node >/dev/null || die "node isn't installed (mise install)"
command -v ffmpeg >/dev/null || die "ffmpeg isn't installed: install your system's ffmpeg (6 or later, with libx264)"
ffmpeg_major="$(ffmpeg -hide_banner -version | sed -n '1s/^ffmpeg version n\{0,1\}\([0-9]\{1,\}\).*/\1/p')"
[[ "$ffmpeg_major" =~ ^[0-9]+$ ]] && [ "$ffmpeg_major" -ge 6 ] ||
  die "ffmpeg 6 or later is needed (found: $(ffmpeg -hide_banner -version | head -n 1))"
# Read each list in full first: under pipefail, `ffmpeg | grep -q` fails when grep stops early (SIGPIPE).
ffmpeg_encoders="$(ffmpeg -hide_banner -encoders 2>/dev/null)"
ffmpeg_decoders="$(ffmpeg -hide_banner -decoders 2>/dev/null)"
grep -q ' libx264 ' <<<"$ffmpeg_encoders" || die "your ffmpeg has no libx264 encoder"
for decoder in webp mjpeg; do
  grep -q " $decoder " <<<"$ffmpeg_decoders" || die "your ffmpeg can't read $decoder pictures"
done
# Nothing past here runs for the check alone (tools/scripts/tests/media-worker.test.mjs).
if [ "${1:-}" = --check-ffmpeg ]; then
  echo "media-worker: ffmpeg is fine" >&2
  exit 0
fi
[ -x "$daprd" ] || die "Dapr's runtime isn't installed: run 'mise install', then 'dapr init --slim --runtime-version 1.19.1'"
# The speech recogniser (apps/media-worker/recogniser/), only with transcription on. A local
# build (localhost/...) is used as it is; any other is pulled now, so a job never waits for it.
recogniser_image=""
if [ "$transcribe" = true ]; then
  command -v podman >/dev/null || die "transcription needs Podman (your system's package)"
  recogniser_image="${RECOGNISER_IMAGE:-ghcr.io/he-is-real/media-recogniser:dev}"
  case "$recogniser_image" in
    localhost/*) podman image exists "$recogniser_image" || die "no image $recogniser_image: build it first" ;;
    *)
      echo "media-worker: pulling the speech recogniser $recogniser_image" >&2
      podman pull -q "$recogniser_image" >/dev/null || die "couldn't pull $recogniser_image"
      ;;
  esac
fi
# A picture video's files go in memory, never on disk: no fallback to /tmp.
[ -n "${XDG_RUNTIME_DIR:-}" ] && [ -d "$XDG_RUNTIME_DIR" ] && [ -O "$XDG_RUNTIME_DIR" ] ||
  die "XDG_RUNTIME_DIR isn't set to a directory you own (your desktop session sets it, e.g. /run/user/$(id -u))"
echo "media-worker: building" >&2
(cd "$root" && pnpm nx run media-worker:build --output-style=static >/dev/null) || die "the build failed"

# This machine's identity: the standard external_account credentials for its certificate,
# which the worker and Dapr both use. `check` refuses a missing or expired certificate (then:
# worker-identity.sh enrol) and prints the project number.
identity_dir="${WORKER_IDENTITY_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/heisreal/worker-identity}"
export WORKER_IDENTITY_DIR="$identity_dir"
number="$(node "$app/dist/identity.js" check)" || exit 1
[[ "$number" =~ ^[0-9]+$ ]] || die "the identity directory has no project number: enrol again"
export GOOGLE_APPLICATION_CREDENTIALS="$identity_dir/credentials.json"
# Which code is running, for the logs' `service.version` (as images get it at build): this
# checkout's commit, unless already set.
SERVICE_VERSION="${SERVICE_VERSION:-$(git -C "$root" rev-parse --short=12 HEAD 2>/dev/null || echo unknown)}"
export SERVICE_VERSION
# The result writer's address: Cloud Run's deterministic one (no gcloud needed).
writer="https://workflow-$number.$region.run.app"

# A picture video's files, in memory, each job in a folder of its own removed when it ends.
runtime="$(mktemp -d "$XDG_RUNTIME_DIR/heisreal-media-worker.XXXXXX")"
chmod 700 "$runtime"
pids=()
cleanup() {
  trap - EXIT INT TERM
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  rm -rf "$runtime"
}
trap cleanup EXIT INT TERM
mkdir -m 700 "$runtime/work"
# Dapr's sidecar sends this with every call to the worker, which refuses anything without it:
# no other program, and no web page posting to 127.0.0.1, can hand the worker a job. New each run.
APP_API_TOKEN="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
export APP_API_TOKEN
# And the sidecar's own API needs this (it also offers nothing but its health check,
# apps/media-worker/dapr/config.yaml), so nobody can reach the worker through Dapr either.
DAPR_API_TOKEN="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
export DAPR_API_TOKEN

# The worker first: Dapr asks it for its subscription when it starts. Its logs also go to Axiom
# and its spans to the traces dataset: it reads the ingest token from Secret
# Manager as media-worker, like the Bunny key.
GCP_PROJECT="$project" MEDIA_WORKER_ACCOUNT="$account" RESULT_WRITER_URL="$writer" \
  BUNNY_STREAM_LIBRARY_ID="$library" BUNNY_STREAM_READONLY_KEY_SECRET=bunny-stream-readonly-key \
  MEDIA_WORKER_WORK_DIR="$runtime/work" \
  AXIOM_DATASET=heisreal-dev AXIOM_TRACES_DATASET=heisreal-traces \
  AXIOM_DOMAIN=eu-central-1.aws.edge.axiom.co \
  AXIOM_TOKEN_SECRET=axiom-ingest-token \
  MEDIA_WORKER_DEFAULT_PICTURE="$app/assets/default-audio-background.jpg" \
  TRANSCRIBE_ENABLED="$transcribe" RECOGNISER_IMAGE="$recogniser_image" \
  APP_PORT="$app_port" node "$app/dist/main.js" &
pids+=("$!")
for _ in $(seq 1 60); do
  kill -0 "${pids[0]}" 2>/dev/null || die "the worker stopped (see its last log line)"
  (exec 3<>"/dev/tcp/127.0.0.1/$app_port") 2>/dev/null && break
  sleep 0.5
done

# Dapr's sidecar: Pub/Sub only, everything on 127.0.0.1, no metrics, no actors or scheduler.
"$daprd" --app-id media-worker --app-port "$app_port" --app-channel-address 127.0.0.1 \
  "${resources[@]}" --config "$app/dapr/config.yaml" \
  --dapr-listen-addresses 127.0.0.1 --dapr-public-listen-address 127.0.0.1 \
  --dapr-internal-grpc-listen-address 127.0.0.1 \
  --dapr-http-port 3511 --dapr-grpc-port 50011 --enable-metrics=false &
pids+=("$!")

echo "media-worker: running as $account against $project, transcription $([ "$transcribe" = true ] && echo on || echo off); Ctrl+C stops it" >&2
# Either stopping stops both.
wait -n "${pids[@]}" || true
