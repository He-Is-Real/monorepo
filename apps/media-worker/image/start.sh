#!/usr/bin/env bash
# The worker image's entry point (CWA-31; ./Containerfile): the media worker and Dapr's sidecar,
# started together as tools/scripts/media-worker.sh starts them on a PC. Either stopping stops
# both, and the container ends with an error, so systemd starts it again
# (infra/worker-os/rootfs/usr/share/containers/systemd/media-worker.container).
#
#   media-worker run     # the worker and daprd (the default command)
#   media-worker check   # only check Node, ffmpeg, daprd and the recogniser are here, then stop
#
# Settings come from the environment; on a worker machine its unit sets them from what the machine
# learned at enrolment (/usr/libexec/worker-os/media-worker-prepare). The worker checks its own
# (src/settings.ts); this script needs GCP_PROJECT, for Dapr's components, and TRANSCRIBE_ENABLED
# (true or false, TC9). With transcription on it hands the worker recognise.py, which runs inside
# this image. The two API tokens are made here, in memory, at every start; they never reach a file
# or a log.
set -euo pipefail

app=/opt/media-worker
script=/opt/recogniser/recognise.py
app_port="${APP_PORT:-7341}"

die() {
  echo "media-worker: $*" >&2
  exit 1
}

check() {
  local node_version
  node_version="$(node --version)" || die "Node 24 is missing"
  [[ $node_version == v24.* ]] || die "Node 24 is missing"
  node --check "$app/main.js" || die "the worker's build is missing"
  daprd --version >/dev/null || die "daprd is missing"
  ffmpeg -hide_banner -version >/dev/null || die "ffmpeg is missing"
  python3 -I -c "import os, sys, onnx_asr, onnxruntime, py3langid
for p in ('$script', '/models/parakeet/encoder-model.int8.onnx', '/models/silero/silero_vad.onnx'):
    os.path.isfile(p) or sys.exit(p + ' is missing')" || die "the recogniser is incomplete"
}

case "${1:-run}" in
  check)
    check
    echo "media-worker: Node, ffmpeg, daprd and the recogniser are here" >&2
    exit 0
    ;;
  run) ;;
  *) die "unknown command $1 (run or check)" ;;
esac

# Transcription (TC9): off unless exactly true. Dapr gets the transcribe-jobs component only when
# it is on, so a worker with it off can never pull a transcribe job.
transcribe="${TRANSCRIBE_ENABLED:-false}"
case "$transcribe" in
  true) export RECOGNISER_SCRIPT="$script" ;;
  false) ;;
  *) die "TRANSCRIBE_ENABLED must be true or false" ;;
esac
export TRANSCRIBE_ENABLED="$transcribe"
unset RECOGNISER_IMAGE

project="${GCP_PROJECT:-}"
[[ "$project" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || die "GCP_PROJECT is missing or malformed"
export WORKER_IDENTITY_DIR="${WORKER_IDENTITY_DIR:?WORKER_IDENTITY_DIR is missing}"
export GOOGLE_APPLICATION_CREDENTIALS="$WORKER_IDENTITY_DIR/credentials.json"
export MEDIA_WORKER_DEFAULT_PICTURE="$app/assets/default-audio-background.jpg"
work="${MEDIA_WORKER_WORK_DIR:?MEDIA_WORKER_WORK_DIR is missing}"
[ -d "$work" ] || mkdir -m 700 "$work"

# Dapr's components as in the repository (apps/media-worker/dapr), for this machine's project.
# In memory: /tmp is the container's own tmpfs.
resources="$(mktemp -d)"
mkdir "$resources/components" "$resources/transcribe"
for name in components/media-jobs.yaml transcribe/transcribe-jobs.yaml; do
  sed "s/^\(      value: \)heisreal-dev\$/\1$project/" "$app/dapr/$name" >"$resources/$name"
  grep -qx "      value: $project" "$resources/$name" || die "no projectId in $name"
done
paths=(--resources-path "$resources/components")
[ "$transcribe" = false ] || paths+=(--resources-path "$resources/transcribe")

# Dapr's sidecar sends APP_API_TOKEN with every call to the worker, which refuses anything
# without it; its own API (only its health check, dapr/config.yaml) needs DAPR_API_TOKEN.
token() { head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n'; }
APP_API_TOKEN="$(token)"
DAPR_API_TOKEN="$(token)"
export APP_API_TOKEN DAPR_API_TOKEN APP_PORT="$app_port"

pids=()
# shellcheck disable=SC2329 # run by the traps below
stop() {
  trap - EXIT INT TERM
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap stop EXIT
trap 'stop; exit 0' INT TERM

# The worker first: Dapr asks it for its subscription when it starts.
node "$app/main.js" &
pids+=("$!")
for _ in $(seq 1 120); do
  kill -0 "${pids[0]}" 2>/dev/null || die "the worker stopped (see its last log line)"
  (exec 3<>"/dev/tcp/127.0.0.1/$app_port") 2>/dev/null && break
  sleep 0.5
done

# Pub/Sub only, everything on 127.0.0.1, no metrics, no actors or scheduler.
daprd --app-id media-worker --app-port "$app_port" --app-channel-address 127.0.0.1 \
  "${paths[@]}" --config "$app/dapr/config.yaml" \
  --dapr-listen-addresses 127.0.0.1 --dapr-public-listen-address 127.0.0.1 \
  --dapr-internal-grpc-listen-address 127.0.0.1 \
  --dapr-http-port 3511 --dapr-grpc-port 50011 --enable-metrics=false &
pids+=("$!")

# Either stopping stops both, and the container ends with an error.
wait -n "${pids[@]}" || true
die "the worker or Dapr's sidecar stopped"
