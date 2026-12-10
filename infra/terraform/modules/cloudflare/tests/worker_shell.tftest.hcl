# The worker shell's Cloudflare side (CWA-22, CWA-6 D, CWA-8a, CWA-8p): a tunnel and a /32
# private route per machine with an address, none for a machine without one; no tunnel secret
# in state; each token's secret in London, readable by the workers' shared identity only; only
# the listed developers may enrol a Cloudflare One Client, which sends only the shell range
# through Cloudflare. Mock providers; the token script is never run (plan only).

mock_provider "google" {}
mock_provider "cloudflare" {
  mock_resource "cloudflare_zero_trust_tunnel_cloudflared" {
    defaults = { id = "0f3c6c1e-6a3b-4c43-9c1b-6f0f6c1e6a3b" }
  }
  mock_resource "cloudflare_zero_trust_access_policy" {
    defaults = { id = "policy-id" }
  }
  mock_resource "cloudflare_zero_trust_access_identity_provider" {
    defaults = { id = "otp-id" }
  }
}

variables {
  environment  = "dev"
  project      = "heisreal-dev"
  account_id   = "bb383095f49cff24dfb72b166e58aa7c"
  api_token    = "unused"
  token_script = "/bin/false"
  machines = {
    joel-pc  = { public_key = "-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----\n", address = "10.213.0.1" }
    church-1 = { public_key = "-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----\n", address = "10.213.0.2" }
    spare    = { public_key = "-----BEGIN PUBLIC KEY-----\nMFkw\n-----END PUBLIC KEY-----\n" }
  }
  shell_users        = ["owner@example.org"]
  media_worker_email = "media-worker@heisreal-dev.iam.gserviceaccount.com"
}

run "a_tunnel_and_route_per_machine_with_an_address" {
  command = plan

  assert {
    condition     = keys(cloudflare_zero_trust_tunnel_cloudflared.machine) == ["church-1", "joel-pc"]
    error_message = "One tunnel per machine with an address; none for a machine without one."
  }
  assert {
    condition = (
      cloudflare_zero_trust_tunnel_cloudflared_route.machine["joel-pc"].network == "10.213.0.1/32" &&
      cloudflare_zero_trust_tunnel_cloudflared_route.machine["church-1"].network == "10.213.0.2/32"
    )
    error_message = "Each tunnel carries exactly its machine's one address."
  }
  assert {
    condition = alltrue([for t in cloudflare_zero_trust_tunnel_cloudflared.machine :
      t.config_src == "cloudflare" && t.tunnel_secret == null
    ])
    error_message = "Cloudflare makes each tunnel's secret, so no secret is ever in state."
  }
}

run "tokens_in_london_for_the_workers_identity_only" {
  command = plan

  assert {
    condition = alltrue([for name, s in google_secret_manager_secret.tunnel_token :
      s.secret_id == "worker-tunnel-${name}" &&
      s.replication[0].user_managed[0].replicas[0].location == "europe-west2"
    ])
    error_message = "One London secret per machine, worker-tunnel-<machine>."
  }
  assert {
    condition = alltrue([for m in google_secret_manager_secret_iam_member.tunnel_token_workers :
      m.role == "roles/secretmanager.secretAccessor" &&
      m.member == "serviceAccount:media-worker@heisreal-dev.iam.gserviceaccount.com"
    ]) && length(google_secret_manager_secret_iam_member.tunnel_token_workers) == 2
    error_message = "Only the workers' shared identity may read the tokens (CWA-8p)."
  }
}

run "only_listed_developers_enrol_a_client_that_routes_only_the_shell_range" {
  command = plan

  assert {
    condition = (
      cloudflare_zero_trust_access_policy.shell_users.decision == "allow" &&
      [for i in cloudflare_zero_trust_access_policy.shell_users.include : i.email.email] == ["owner@example.org"] &&
      cloudflare_zero_trust_access_application.device_enrolment.type == "warp"
    )
    error_message = "Only the listed developers may enrol a Cloudflare One Client."
  }
  assert {
    condition = (
      [for i in cloudflare_zero_trust_device_default_profile.this.include : i.address] == ["10.213.0.0/16"] &&
      cloudflare_zero_trust_device_default_profile.this.service_mode_v2.mode == "warp" &&
      cloudflare_zero_trust_device_settings.this.gateway_proxy_enabled == true
    )
    error_message = "The client runs in full (warp) mode and sends only the shell range through Cloudflare, whose TCP proxy reaches the tunnels."
  }
}

run "refuses_an_address_outside_the_range" {
  command = plan
  variables {
    machines = { joel-pc = { address = "192.168.1.10" } }
  }
  expect_failures = [var.machines]
}

run "refuses_two_machines_on_one_address" {
  command = plan
  variables {
    machines = { a = { address = "10.213.0.1" }, b = { address = "10.213.0.1" } }
  }
  expect_failures = [var.machines]
}
