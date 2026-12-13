#!/usr/bin/env bash
# A shell on a worker machine (CWA-21; docs/runbooks/worker-os.md, "Shell"), from a developer's
# machine, with a certificate that works for 10 minutes (CWA-5 B, WES-3 A).
#
#   tools/scripts/worker-shell.sh <machine>              an interactive shell as `developer`
#   tools/scripts/worker-shell.sh <machine> <command…>   runs the command, prints its output and
#                                                        exits with its exit code (no terminal,
#                                                        no questions: how agents use it)
#   tools/scripts/worker-shell.sh ca                     writes shell-ca's public half into the
#                                                        image (once, after the first gcp apply)
#
# `sudo` needs no password on the machine (CWA-8k). Every login and command is logged there
# (CWA-8l): `journalctl -t worker-shell`.
#
# What it does: makes a throwaway Ed25519 key in a private temporary folder; sends its public
# half to shell-signer with your gcloud sign-in (`gcloud auth print-identity-token`); gets back a
# certificate in your name for 10 minutes; reads the machine's OpenTofu line (gcp root output
# `worker_machines`) for its private address and its own key; then connects with ssh to that
# address through the Cloudflare One Client, refusing any machine whose host key is not the one
# in that line. The key and certificate are deleted when it ends.
#
# Needs: gcloud signed in (`gcloud auth login --update-adc`) as an account allowed to call
# shell-signer, `mise install` (OpenTofu, jq), OpenSSH, curl, and the Cloudflare One Client
# connected (docs/tooling-and-accounts.md). In production, an agent opens a shell only when a
# person asked for it.
#
# Testing against a container or virtual machine: WORKER_SHELL_PROXY_COMMAND is passed to ssh as
# its ProxyCommand instead of going through Cloudflare.
#
# Exit codes: 64 usage, 69 something it needs is missing or refused, otherwise ssh's (the
# command's, or 255 when ssh itself failed).
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
project=heisreal-dev
region=europe-west2
environment=dev

usage() {
  sed -n '5,11p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
}
die() {
  echo "worker-shell.sh: $*" >&2
  exit 69
}

[ $# -ge 1 ] || usage
case "$1" in -h | --help) usage ;; esac

for tool in gcloud jq ssh ssh-keygen curl; do
  command -v "$tool" > /dev/null || die "$tool is not installed (docs/tooling-and-accounts.md)"
done

# The gcp root's outputs (shell-signer's key version, the machines' lines), read from OpenTofu's
# state as tf.sh's identity. Initialises the root in this checkout the first time.
gcp_outputs() {
  if [ ! -d "$repo/infra/terraform/live/dev/gcp/.terraform" ]; then
    "$repo/tools/scripts/tf.sh" gcp init -input=false > /dev/null 2>&1 ||
      die "couldn't initialise the gcp OpenTofu root (gcloud auth login --update-adc?)"
  fi
  "$repo/tools/scripts/tf.sh" gcp output -json gcp 2> /dev/null ||
    die "couldn't read the gcp OpenTofu root's outputs (gcloud auth login --update-adc?)"
}

work="$(mktemp -d "${TMPDIR:-/tmp}/worker-shell.XXXXXX")"
chmod 700 "$work"
trap 'rm -rf "$work"' EXIT

# --- ca: shell-ca's public half into the image ---------------------------------------------------
if [ "$1" = ca ]; then
  [ $# -eq 1 ] || usage
  version="$(gcp_outputs | jq -er '.shell_ca_key_version | strings')" ||
    die 'shell_signer is not applied in the gcp root yet'
  gcloud kms keys versions get-public-key "${version##*/}" --key shell-ca --keyring worker-identity \
    --location "$region" --project "$project" --output-file "$work/ca.pem" > /dev/null ||
    die "couldn't read shell-ca's public key"
  out="$repo/infra/worker-os/rootfs/usr/lib/worker-os/shell-ca/$environment.pub"
  mkdir -p "$(dirname "$out")"
  line="$(ssh-keygen -i -m PKCS8 -f "$work/ca.pem")"
  [[ "$line" == ecdsa-sha2-nistp256\ * ]] || die 'shell-ca is not an EC P-256 key'
  echo "$line shell-ca $environment ($version)" > "$out"
  echo "worker-shell.sh: wrote ${out#"$repo"/}; commit it so the next image trusts it" >&2
  exit 0
fi

# --- a shell --------------------------------------------------------------------------------------
machine="$1"
shift
[[ "$machine" =~ ^[a-z][a-z0-9-]{0,28}[a-z0-9]$ ]] || die "'$machine' is not a machine name"

outputs="$(gcp_outputs)"
line="$(jq -c --arg m "$machine" '.worker_machines[$m] // empty' <<< "$outputs")"
[ -n "$line" ] || die "$machine is not in worker_identity.machines (gcp root)"
address="$(jq -er '.address | strings' <<< "$line")" || die "$machine's OpenTofu line has no address yet"
[[ "$address" =~ ^10\.213\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || die "$machine's address is not in 10.213.0.0/16"
# public_key: base64 of the key's DER SubjectPublicKeyInfo, as the machine's screen shows it.
public_key="$(jq -er '.public_key | strings' <<< "$line")" || die "$machine's OpenTofu line has no public key yet"
[[ "$public_key" =~ ^[A-Za-z0-9+/]+={0,2}$ ]] || die "$machine's public key is not base64"
{
  echo '-----BEGIN PUBLIC KEY-----'
  fold -w 64 <<< "$public_key"
  echo '-----END PUBLIC KEY-----'
} > "$work/host.pem"

# Pin the host key: the machine's own key from its OpenTofu line, and no other.
host_key="$(ssh-keygen -i -m PKCS8 -f "$work/host.pem" 2> /dev/null)" || die "$machine's public key is not a key"
[[ "$host_key" == ecdsa-sha2-nistp256\ * ]] || die "$machine's public key is not EC P-256"
echo "$address $host_key" > "$work/known_hosts"

# The throwaway key, and a certificate for it.
ssh-keygen -q -t ed25519 -N '' -C '' -f "$work/key"
signer="$(gcloud run services describe shell-signer --region "$region" --project "$project" \
  --format 'value(status.url)' 2> /dev/null)" || true
[[ "$signer" == https://* ]] || die "couldn't find shell-signer (is shell_signer applied in the gcp root?)"
id_token="$(gcloud auth print-identity-token 2> /dev/null)" || die 'not signed in to gcloud (gcloud auth login)'
status="$(jq -n --arg k "$(cat "$work/key.pub")" '{publicKey: $k}' |
  curl --silent --show-error --max-time 30 -o "$work/reply.json" -w '%{http_code}' \
    -H @<(printf 'Authorization: Bearer %s\n' "$id_token") -H 'Content-Type: application/json' \
    --data-binary @- "$signer/v1/ssh-certificates")" || die "couldn't reach shell-signer"
unset id_token
case "$status" in
201) ;;
# Two places refuse. Cloud Run's IAM (no run.invoker) answers in HTML before shell-signer runs,
# so shell-signer's log has no line for it; shell-signer itself answers JSON `shell_refused`, and
# its request line says why (docs/runbooks/worker-os.md, "When it doesn't work").
401 | 403)
  if jq -e '.code == "shell_refused"' "$work/reply.json" > /dev/null 2>&1; then
    die "shell-signer refused you ($status): its request log line says why (error.message, ssh_certificate.identity_header)"
  fi
  die "Cloud Run refused you ($status) before shell-signer ran: your gcloud account needs run.invoker, given only to shell_signer.callers (gcp root)"
  ;;
*) die "shell-signer answered $status" ;;
esac
jq -er '.certificate | strings' "$work/reply.json" > "$work/key-cert.pub" || die 'shell-signer sent no certificate'
echo "worker-shell.sh: certificate $(jq -r .serial "$work/reply.json") for $machine ($address), valid until $(jq -r .validBefore "$work/reply.json")" >&2

options=(
  -F none
  -i "$work/key"
  -o "CertificateFile=$work/key-cert.pub"
  -o IdentitiesOnly=yes
  -o IdentityAgent=none
  -o "UserKnownHostsFile=$work/known_hosts"
  -o GlobalKnownHostsFile=/dev/null
  -o StrictHostKeyChecking=yes
  -o HostKeyAlgorithms=ecdsa-sha2-nistp256
  -o BatchMode=yes
  -o ConnectTimeout=20
  -o ServerAliveInterval=30
  -o LogLevel=ERROR
)
[ -z "${WORKER_SHELL_PROXY_COMMAND:-}" ] || options+=(-o "ProxyCommand=$WORKER_SHELL_PROXY_COMMAND")

code=0
if [ $# -eq 0 ]; then
  ssh "${options[@]}" -t "developer@$address" || code=$?
else
  # One command, no terminal: its output and exit code come back, nothing waits for a person.
  ssh "${options[@]}" -T "developer@$address" -- "$@" || code=$?
fi
if [ "$code" -eq 255 ]; then
  echo "worker-shell.sh: ssh couldn't connect to $machine ($address). Is the Cloudflare One Client connected (warp-cli --accept-tos status), and is the machine on?" >&2
fi
exit "$code"
