#!/usr/bin/env bash
# Copies one Cloudflare tunnel's token into its Secret Manager secret, without printing it or
# writing it anywhere else. Run by the cloudflare OpenTofu root (terraform_data.tunnel_token) when
# a machine's tunnel is made, as the root's identity (tf-deployer; tf.sh sets gcloud's
# impersonation). The token stays out of OpenTofu's state: Cloudflare's provider can only put it
# there, so it is read from Cloudflare's API here instead.
#
# Environment: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT, TUNNEL_ID, SECRET, PROJECT.
set -euo pipefail

for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT TUNNEL_ID SECRET PROJECT; do
  [ -n "${!v:-}" ] || { echo "worker-tunnel-token.sh: $v is not set" >&2; exit 64; }
done
[[ "$CLOUDFLARE_ACCOUNT" =~ ^[0-9a-f]{32}$ ]] || { echo 'worker-tunnel-token.sh: bad account id' >&2; exit 64; }
[[ "$TUNNEL_ID" =~ ^[0-9a-f-]{36}$ ]] || { echo 'worker-tunnel-token.sh: bad tunnel id' >&2; exit 64; }
[[ "$SECRET" =~ ^worker-tunnel-[a-z0-9-]+$ ]] || { echo 'worker-tunnel-token.sh: bad secret name' >&2; exit 64; }

# The API token goes in a header read from a pipe, never on a command line.
curl --silent --show-error --fail --max-time 30 \
  -H @<(printf 'Authorization: Bearer %s\n' "$CLOUDFLARE_API_TOKEN") \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT/cfd_tunnel/$TUNNEL_ID/token" |
  jq -jer '.result | strings | select(length > 0)' |
  gcloud secrets versions add "$SECRET" --project="$PROJECT" --data-file=- --quiet > /dev/null
echo "worker-tunnel-token.sh: token for tunnel $TUNNEL_ID written to $SECRET" >&2
