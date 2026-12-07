# The worker shell's Cloudflare side (CWA-22, CWA-6 D; live/dev/cloudflare says how it fits).
# Tested with mock providers (tests/).

locals {
  # Machines whose line carries an address; one without an address gets no tunnel.
  machines = { for name, line in var.machines : name => line if try(line.address, null) != null }
}

# --- One tunnel per machine ----------------------------------------------------------------------
resource "cloudflare_zero_trust_tunnel_cloudflared" "machine" {
  for_each = local.machines

  account_id = var.account_id
  name       = "worker-${var.environment}-${each.key}"
  # Configured here, not on the machine. No tunnel_secret: Cloudflare makes it, so it's never in
  # state.
  config_src = "cloudflare"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_route" "machine" {
  for_each = local.machines

  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.machine[each.key].id
  network    = "${each.value.address}/32"
  comment    = "worker shell: ${each.key}"
}

# --- Each tunnel's token, for the machine ----------------------------------------------------------
resource "google_secret_manager_secret" "tunnel_token" {
  for_each = local.machines

  project   = var.project
  secret_id = "worker-tunnel-${each.key}"
  labels    = { environment = var.environment, component = "worker-shell" }

  replication {
    user_managed {
      replicas {
        location = "europe-west2" # GDPR: stays in the UK
      }
    }
  }
}

# CWA-8p: workers of one environment share an identity, so any enrolled worker may read the
# environment's tunnel tokens.
resource "google_secret_manager_secret_iam_member" "tunnel_token_workers" {
  for_each = local.machines

  project   = var.project
  secret_id = google_secret_manager_secret.tunnel_token[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${var.media_worker_email}"
}

# Writes the token once per tunnel (again when the tunnel or the secret is replaced). Nothing is
# printed and nothing reaches state: the script reads the token from Cloudflare and pipes it to
# `gcloud secrets versions add` as tf-deployer.
resource "terraform_data" "tunnel_token" {
  for_each = local.machines

  triggers_replace = [
    cloudflare_zero_trust_tunnel_cloudflared.machine[each.key].id,
    google_secret_manager_secret.tunnel_token[each.key].id,
  ]

  provisioner "local-exec" {
    command = var.token_script
    environment = {
      CLOUDFLARE_API_TOKEN = var.api_token
      CLOUDFLARE_ACCOUNT   = var.account_id
      TUNNEL_ID            = cloudflare_zero_trust_tunnel_cloudflared.machine[each.key].id
      SECRET               = google_secret_manager_secret.tunnel_token[each.key].secret_id
      PROJECT              = var.project
    }
  }
}

# --- The Cloudflare One Client on a developer's machine --------------------------------------------
# A one-time PIN to the developer's email, the login method for enrolling the client.
resource "cloudflare_zero_trust_access_identity_provider" "one_time_pin" {
  account_id = var.account_id
  name       = "One-time PIN"
  type       = "onetimepin"
  config     = {}
}

resource "cloudflare_zero_trust_access_policy" "shell_users" {
  account_id = var.account_id
  name       = "Worker shell: developers"
  decision   = "allow"
  include    = [for email in var.shell_users : { email = { email = email } }]
}

# Device enrolment: only the developers above may sign a Cloudflare One Client in.
resource "cloudflare_zero_trust_access_application" "device_enrolment" {
  account_id   = var.account_id
  name         = "Warp Login App"
  type         = "warp"
  allowed_idps = [cloudflare_zero_trust_access_identity_provider.one_time_pin.id]
  policies = [{
    id         = cloudflare_zero_trust_access_policy.shell_users.id
    precedence = 1
  }]
}

# The client sends only the worker shell's range through Cloudflare (include mode); the rest of
# the developer's traffic goes as before. The mode is pinned so a change in the dashboard shows
# as drift.
resource "cloudflare_zero_trust_device_default_profile" "this" {
  account_id = var.account_id
  # Full client mode: only it carries traffic to the private range (DNS-only or proxy mode do not).
  service_mode_v2 = { mode = "warp" }
  include = [{
    address     = var.shell_range
    description = "Worker machines' private addresses (worker shell)"
  }]
}

# Cloudflare's TCP proxy carries the client's traffic to the tunnels' private routes.
resource "cloudflare_zero_trust_device_settings" "this" {
  account_id            = var.account_id
  gateway_proxy_enabled = true
}

output "tunnels" {
  description = "Each machine's tunnel id and private address (no token)."
  value = { for name, line in local.machines : name => {
    tunnel_id = cloudflare_zero_trust_tunnel_cloudflared.machine[name].id
    address   = line.address
  } }
}
