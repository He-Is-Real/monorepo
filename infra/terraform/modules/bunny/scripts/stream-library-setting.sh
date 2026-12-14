#!/usr/bin/env bash
# Sets one boolean setting of a Bunny Stream library that the bunnynet provider can't manage
# (EnableCaptionsInPlaylist, TC12). Run by OpenTofu's local-exec provisioner in modules/bunny
# (terraform_data.stream_library_setting); also safe by hand.
# Idempotent: it reads the setting first and writes only when it differs, then reads it back.
#
# Environment:
#   LIBRARY_ID       the Stream library's id
#   SETTING          the library field, e.g. EnableCaptionsInPlaylist
#   VALUE            true or false
#   BUNNY_API_KEY    the Bunny account API key. When empty (a destroy-time provisioner can't
#                    be given it), it's read from Secret Manager: BUNNY_KEY_SECRET in
#                    GCP_PROJECT, with gcloud's current identity.
#
# The key is never put on a command line (curl reads the header from stdin) or printed.
# Needs bash, curl and jq (and gcloud for the fallback): all on GitHub's ubuntu runners.
set -euo pipefail

die() {
  echo "stream-library-setting: $*" >&2
  exit 1
}

[[ "${LIBRARY_ID:-}" =~ ^[0-9]+$ ]] || die "LIBRARY_ID must be a number"
[[ "${SETTING:-}" =~ ^[A-Za-z][A-Za-z0-9]*$ ]] || die "SETTING must be a field name"
[[ "${VALUE:-}" == true || "${VALUE:-}" == false ]] || die "VALUE must be true or false"
api="${BUNNY_API_URL:-https://api.bunny.net}"

key="${BUNNY_API_KEY:-}"
if [[ -z "$key" ]]; then
  [[ -n "${BUNNY_KEY_SECRET:-}" && -n "${GCP_PROJECT:-}" ]] ||
    die "no BUNNY_API_KEY, and no BUNNY_KEY_SECRET and GCP_PROJECT to read it from"
  key="$(gcloud secrets versions access latest --secret="$BUNNY_KEY_SECRET" \
    --project="$GCP_PROJECT" --quiet 2> /dev/null)" ||
    die "couldn't read $BUNNY_KEY_SECRET from Secret Manager"
fi
unset BUNNY_API_KEY

# bunny <method> [json body]: the library as JSON on stdout. The AccessKey header comes from
# stdin (`-H @-`), so the key is in no process's arguments.
bunny() {
  local method="$1" body="${2:-}"
  local args=(-fsS --retry 3 --max-time 30 -X "$method" -H @- -H "Accept: application/json")
  [[ -z "$body" ]] || args+=(-H "Content-Type: application/json" --data "$body")
  curl "${args[@]}" "$api/videolibrary/$LIBRARY_ID" <<< "AccessKey: $key"
}

# Only the one field leaves jq: the library JSON holds the library's own keys.
read_setting() {
  jq -er --arg f "$SETTING" 'if has($f) then .[$f] | tostring else error("no field \($f)") end'
}

current="$(bunny GET | read_setting)" || die "couldn't read $SETTING of library $LIBRARY_ID"
if [[ "$current" == "$VALUE" ]]; then
  echo "stream-library-setting: library $LIBRARY_ID $SETTING is already $VALUE"
  exit 0
fi

bunny POST "{\"$SETTING\": $VALUE}" > /dev/null || die "couldn't set $SETTING on library $LIBRARY_ID"
after="$(bunny GET | read_setting)" || die "couldn't read $SETTING back"
[[ "$after" == "$VALUE" ]] || die "library $LIBRARY_ID $SETTING is $after after setting it to $VALUE"
echo "stream-library-setting: library $LIBRARY_ID $SETTING $current -> $VALUE"
