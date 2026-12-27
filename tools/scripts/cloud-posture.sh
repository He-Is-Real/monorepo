#!/usr/bin/env bash
# The weekly check of our Google Cloud settings with Prowler (.github/workflows/cloud-posture.yml;
# tests: tests/cloud-posture.test.mjs). The repository is public, so its logs are too: findings go
# only to the private results bucket, never to the log or the step summary.
#
#   tools/scripts/cloud-posture.sh install <venv>   Prowler from tools/prowler, every package
#                                                   checked against its pinned hash
#   tools/scripts/cloud-posture.sh check <venv>     the mute file and exclusions name real checks
#   tools/scripts/cloud-posture.sh scan <venv>      scan, then upload the results
#
# scan reads POSTURE_PROJECT (the project to check) and POSTURE_BUCKET (where results go), and
# POSTURE_RUN (names the results; default: the time). Findings never fail it. It fails when
# the scan broke or left something unread: Prowler failed, found nothing, logged a warning or error
# tools/prowler/expected-errors.txt doesn't name, gave a MANUAL result for a check
# tools/prowler/judgement-checks.txt doesn't name, or the results couldn't be uploaded.
# Exit codes: 64 usage, 1 failed.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
config="$here/../prowler"

usage() {
  sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
}

# Non-comment, non-blank lines of a config file. A blank line given to grep -f would match
# everything.
entries() { grep -v -E '^[[:space:]]*(#|$)' "$1" || true; }

install() {
  local venv="$1"
  python3 -I -c 'import sys; sys.exit(sys.version_info[:2] != (3, 12))' || {
    echo "Prowler's pins are for Python 3.12 (tools/prowler/requirements.txt): found $(python3 --version)" >&2
    exit 1
  }
  python3 -I -m venv "$venv"
  local pip=("$venv/bin/python" -I -m pip --disable-pip-version-check --quiet)
  # Build tools first, wheels only; then everything else with them, so the dependencies that ship
  # only as source build with pinned tools rather than whatever pip would fetch.
  "${pip[@]}" install --require-hashes --no-deps --only-binary=:all: -r "$config/build-requirements.txt"
  "${pip[@]}" install --require-hashes --no-deps --no-build-isolation -r "$config/requirements.txt"
  complete "$venv"
  "$venv/bin/prowler" --version
}

# Every package the installed ones require is there, except those tools/prowler/overrides.txt leaves
# out of Prowler's. Anything else pip says as it fails, on either stream, fails the install.
complete() {
  local venv="$1" said left names
  if said="$("$venv/bin/python" -I -m pip --disable-pip-version-check check 2>&1)"; then return; fi
  names="$(entries "$config/overrides.txt" | cut -d ' ' -f 1 | paste -sd '|')"
  left="$(grep -v -i -x -E "prowler [^ ]+ requires ($names), which is not installed\." <<<"$said" || true)"
  # Failing without a word is pip breaking, not a package we left out.
  if [ -z "$said" ] || [ -n "$left" ]; then
    echo "pip check failed: ${left:-no output}" >&2
    return 1
  fi
}

# Every check the mute file, the exclusions or the judgement list name exists in this Prowler, so a
# renamed check can't silently stop being muted, excluded or judged after an update.
check() {
  local venv="$1" known missing=0 name
  known="$("$venv/bin/prowler" gcp --list-checks-json --no-banner)"
  while read -r name; do
    if ! grep -q -F "\"$name\"" <<<"$known"; then
      echo "Unknown Prowler check: $name" >&2
      missing=1
    fi
  done < <(
    entries "$config/excluded-checks.txt"
    entries "$config/judgement-checks.txt"
    sed -n -E "s/^ {8}'([a-z0-9_]+)':\$/\1/p" "$config/mutelist.yaml"
  )
  return "$missing"
}

# A plain XML-API PUT rather than `gcloud storage cp`, which reads the object back: the scan's
# identity may only create objects, never read or replace them (as the backup job,
# infra/k8s/surrealdb/base/backup-cronjob.yaml). Content-MD5 makes Cloud Storage refuse a corrupted
# upload; generation-match 0 refuses to replace an object.
upload() {
  local file="$1" bucket="$2" object="$3" token md5
  token="$(gcloud auth print-access-token)"
  md5="$(openssl dgst -md5 -binary "$file" | base64)"
  curl -sSf -o /dev/null -X PUT --upload-file "$file" \
    -H @<(printf 'Authorization: Bearer %s\n' "$token") \
    -H "Content-MD5: $md5" \
    -H 'Content-Type: application/gzip' \
    -H 'x-goog-if-generation-match: 0' \
    "https://storage.googleapis.com/$bucket/$object"
}

summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$1" >>"$GITHUB_STEP_SUMMARY"; fi
  echo "$1"
}

scan() {
  local venv="$1"
  : "${POSTURE_PROJECT:?}" "${POSTURE_BUCKET:?}"
  local name work results code=0 problems=()
  name="${POSTURE_RUN:-$(date -u +%Y%m%dT%H%M%SZ)}"
  work="$(mktemp -d)"
  results="$work/$name"
  mkdir -p "$results"

  local excluded
  mapfile -t excluded < <(entries "$config/excluded-checks.txt")
  # All of Prowler's own output goes into the results: it prints findings. WARNING, not ERROR:
  # Prowler logs some failed reads as warnings (a bucket's IAM policy). LOG_LEVEL in the
  # environment would override --log-level, so it is set too.
  LOG_LEVEL=WARNING "$venv/bin/prowler" gcp --project-id "$POSTURE_PROJECT" --no-banner \
    --mutelist-file "$config/mutelist.yaml" --excluded-check "${excluded[@]}" \
    --output-formats csv html json-ocsf --output-directory "$results" --output-filename posture \
    --log-level WARNING --log-file "$results/prowler.log" >"$results/prowler.out" 2>&1 || code=$?
  # Every framework's view of the same findings: many megabytes, nothing new.
  rm -rf "$results/compliance"

  # 3: there are failed findings, which is what a scan is for.
  [ "$code" -eq 0 ] || [ "$code" -eq 3 ] || problems+=("Prowler exited $code: read prowler.out in the results.")

  # Results, and MANUAL results whose check judgement-checks.txt doesn't name: Prowler gives MANUAL
  # when it could not read a setting (a bucket's IAM policy, Access Approval, a VM's boot disk).
  local counts findings=0 unread=0 judged
  mapfile -t judged < <(entries "$config/judgement-checks.txt")
  if [ -s "$results/posture.ocsf.json" ]; then
    counts="$(python3 -I -c '
import json, sys
found = json.load(open(sys.argv[1]))
judged = set(sys.argv[2:])
unread = [f for f in found if f.get("status_code") == "MANUAL" and f["metadata"]["event_code"] not in judged]
print(len(found), len(unread))' "$results/posture.ocsf.json" "${judged[@]}")" || counts='0 0'
    read -r findings unread <<<"$counts"
  fi
  [ "$findings" -gt 0 ] || problems+=("Prowler reported nothing, so nothing was checked.")
  [ "$unread" -eq 0 ] || problems+=("$unread result(s) could not be checked (MANUAL): read posture.ocsf.json in the results.")

  local unexpected=0
  if [ -s "$results/prowler.log" ]; then
    unexpected="$(grep -c -v -E -f <(entries "$config/expected-errors.txt") "$results/prowler.log" || true)"
  fi
  [ "$unexpected" -eq 0 ] || problems+=("Prowler logged $unexpected problem(s) that tools/prowler/expected-errors.txt doesn't name: read prowler.log in the results.")

  local object="gs://$POSTURE_BUCKET/$name.tar.gz"
  if tar -czf "$work/$name.tar.gz" -C "$work" "$name" &&
    upload "$work/$name.tar.gz" "$POSTURE_BUCKET" "$name.tar.gz"; then
    summary "Prowler checked $POSTURE_PROJECT ($findings results). Developers read them in $object."
  else
    problems+=("The results could not be uploaded to $object.")
  fi
  rm -rf "$work"

  [ "${#problems[@]}" -eq 0 ] && return 0
  local problem
  for problem in "${problems[@]}"; do
    summary "Scan failed: $problem"
    echo "::error::$problem"
  done
  return 1
}

[ "$#" -eq 2 ] || usage
case "$1" in
install | check | scan) "$1" "$2" ;;
*) usage ;;
esac
