#!/usr/bin/env bash
# Worker machines that asked to enrol and were refused because OpenTofu does not list them, or
# lists their name with another key (docs/runbooks/worker-os.md, "Enrolment"; CWA-23, CWA-8q).
# Reads worker-enrol's refusals from Cloud Logging (each holds only the machine's name and its
# key's SHA-256) and prints, per machine, its key fingerprint and the OpenTofu line to add.
#
#   tools/scripts/worker-pending.sh [--days N]      (default 7; Cloud Logging keeps 30)
#
# The log holds no key, only its fingerprint, so the line's key comes from the machine's own
# screen: scan its QR code (`worker-identity qr` at its console), which holds the whole line. Anyone on the internet can cause a
# refusal with any name, so add a line only for a machine in front of you whose screen shows the
# same name and fingerprint. Read-only: needs gcloud signed in (`gcloud auth login`) and jq.
set -euo pipefail

project=heisreal-dev
days=7
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
main_tf="${WORKER_PENDING_MAIN_TF:-$root/infra/terraform/live/dev/gcp/main.tf}"

die() {
  echo "worker-pending: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --days)
      [ $# -ge 2 ] && [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge 1 ] && [ "$2" -le 30 ] ||
        die "--days takes a whole number from 1 to 30"
      days="$2"
      shift 2
      ;;
    -h | --help)
      sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

command -v gcloud >/dev/null || die "gcloud isn't installed (docs/tooling-and-accounts.md)"
command -v jq >/dev/null || die "jq isn't installed"

filter='resource.type="cloud_run_revision" AND resource.labels.service_name="worker-enrol"'
filter+=' AND jsonPayload.step="enrolment_refused"'
filter+=' AND (jsonPayload.reason="name_not_listed" OR jsonPayload.reason="key_not_listed")'
entries="$(gcloud logging read "$filter" --project "$project" --freshness "${days}d" \
  --format=json --limit 5000)" || die "could not read Cloud Logging (is your gcloud login current?)"

# The SHA-256 of each key already in the machine list, so a machine whose line is there (and
# only waits for the apply) is told apart.
listed="$(grep -oE '"cw-[0-9a-f]{12}" *= *\{ *public_key *= *"[A-Za-z0-9+/=]+"' "$main_tf" 2>/dev/null |
  sed -E 's/^"([^"]+)".*public_key *= *"([^"]+)"/\1 \2/' |
  while read -r name key; do
    printf '%s %s\n' "$name" "$(printf '%s' "$key" | base64 -d | sha256sum | cut -d' ' -f1)"
  done)" || listed=""

# One row per name and key: the newest time, how many refusals. Only well-formed values pass.
rows="$(jq -r '
  [ .[] | .jsonPayload as $p
    | select(($p.machine // "") | test("^[a-z][a-z0-9-]{0,28}[a-z0-9]$"))
    | select(($p.key_sha256 // "") | test("^[0-9a-f]{64}$"))
    | { machine: $p.machine, key: $p.key_sha256, at: .timestamp } ]
  | group_by([.machine, .key])
  | map({ machine: .[0].machine, key: .[0].key, last: (map(.at) | max), count: length })
  | sort_by(.last) | reverse
  | .[] | [.machine, .key, .last, (.count | tostring)] | @tsv
' <<<"$entries")"

if [ -z "$rows" ]; then
  echo "No refused machines in the last $days days ($project)."
  exit 0
fi

echo "Machines refused by worker-enrol in the last $days days ($project), newest first:"
while IFS=$'\t' read -r machine key last count; do
  fingerprint="$(printf '%s' "${key:0:32}" | sed -E 's/(.{4})/\1 /g; s/ $//')"
  echo
  echo "$machine   key $fingerprint"
  echo "  last asked ${last:0:10} ${last:11:5} UTC, refused $count times"
  if grep -qxF "$machine $key" <<<"$listed"; then
    echo "  Already in main.tf with this key: apply the gcp root, and it enrols within 5 minutes."
    continue
  fi
  echo "  The line to add under worker_identity.machines in infra/terraform/live/dev/gcp/main.tf:"
  echo "    \"$machine\" = { public_key = \"<the key from the machine's screen>\" }"
done <<<"$rows"
cat <<'TEXT'

Before adding a line: at the machine, check its screen shows the same name and key fingerprint,
and take the whole line from its QR code (Ctrl and minus, then `worker-identity qr` at its
console; `worker-identity` shows the line as text). Anyone can cause a refusal, so never add a
line for a machine you have not matched (CWA-8q).
TEXT
