# A shell on a worker machine (CWA-21; CWA-5 B: "a signing service, shell-signer, is built from
# the start and nobody signs with the key directly"; route WES-3 A, Joel 2026-12-07). How to use
# it: docs/runbooks/worker-os.md, "Shell".
#
#   developer's machine: tools/scripts/worker-shell.sh <machine> [command]
#     ── throwaway Ed25519 key; its public half, with the gcloud sign-in ──▶ shell-signer
#   shell-signer (Cloud Run; only `callers` hold run.invoker, and it checks the list again)
#     ── KMS asymmetricSign with shell-ca ──▶ 10-minute OpenSSH certificate, principal developer,
#        key id = the caller's email; logged with the environment, serial and expiry (CWA-8l)
#   developer's machine ── Cloudflare One Client ── tunnel (live/dev/cloudflare) ──▶ sshd on the
#     machine, which trusts only this environment's shell-ca (infra/worker-os)
#
# shell-ca is one key per environment, so a dev certificate opens nothing in production. Its
# public half goes into the image (`tools/scripts/worker-shell.sh ca`, committed under
# infra/worker-os/rootfs/usr/lib/worker-os/shell-ca/). Only shell-signer's account may sign with
# it (authoritative key policy); developers reach it through roles/owner, which always shows in
# Google's audit log. Removing an email from `callers` stops new certificates at once; the last
# one dies within 10 minutes.
#
# Order: (1) apply: the key, the account and the service (Google's placeholder until
# `shell-signer = "main"` is in images.auto.tfvars, after its first Release Images build);
# (2) `tools/scripts/worker-shell.sh ca`, commit the public half: the next image trusts it.

locals {
  shell_signer = local.worker_identity && var.shell_signer != null
  # Each machine's OpenTofu line (worker_identity.machines) as the shell needs it: its own key's
  # public half (sshd's host key, which tools/scripts/worker-shell.sh pins) and its tunnel's
  # private address (live/dev/cloudflare).
  worker_machine_lines = local.worker_identity ? var.worker_identity.machines : {}
}

# In the worker identity's key ring: tf-deployer already manages that ring and only that ring
# (bootstrap), and a key ring can't be deleted anyway.
resource "google_kms_crypto_key" "shell_ca" {
  count = local.shell_signer ? 1 : 0

  name     = "shell-ca"
  key_ring = google_kms_key_ring.worker_identity[0].id
  purpose  = "ASYMMETRIC_SIGN"
  labels   = merge(local.labels, { component = "worker-shell" })

  # ecdsa-sha2-nistp256 in OpenSSH: SHA-256 over the certificate, as Cloud KMS signs.
  version_template {
    algorithm        = "EC_SIGN_P256_SHA256"
    protection_level = "SOFTWARE"
  }

  # Every machine's image trusts this key's public half: losing it means a new image.
  lifecycle {
    prevent_destroy = true
  }
}

locals {
  shell_ca_key_version = local.shell_signer ? "${google_kms_crypto_key.shell_ca[0].id}/cryptoKeyVersions/1" : ""
}

data "google_iam_policy" "shell_ca" {
  count = local.shell_signer ? 1 : 0

  binding {
    role    = "roles/cloudkms.signer"
    members = [google_service_account.shell_signer[0].member]
  }
  # The public half, which every certificate carries.
  binding {
    role    = "roles/cloudkms.publicKeyViewer"
    members = [google_service_account.shell_signer[0].member]
  }
}

# Authoritative on the key: shell-signer signs, nobody else is granted anything on it.
resource "google_kms_crypto_key_iam_policy" "shell_ca" {
  count = local.shell_signer ? 1 : 0

  crypto_key_id = google_kms_crypto_key.shell_ca[0].id
  policy_data   = data.google_iam_policy.shell_ca[0].policy_data
}

resource "google_service_account" "shell_signer" {
  count = local.shell_signer ? 1 : 0

  project      = var.project_id
  account_id   = "shell-signer"
  display_name = "Cloud Run: shell-signer (signs 10-minute shell certificates with the KMS key)"
}

resource "google_cloud_run_v2_service" "shell_signer" {
  count = local.shell_signer ? 1 : 0

  project             = var.project_id
  name                = "shell-signer"
  location            = var.region
  deletion_protection = var.run_deletion_protection
  labels              = merge(local.labels, { component = "worker-shell" })

  # Called from a developer's machine on the internet; Cloud Run refuses any request without a
  # Google ID token of a run.invoker (`callers` only) before our code runs.
  ingress              = "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = false

  template {
    service_account = google_service_account.shell_signer[0].email

    scaling {
      min_instance_count = 0
      max_instance_count = 1 # a few shells a day; scale to zero
    }

    # No VPC access: it reaches only Cloud KMS, never the database.

    containers {
      image = lookup(var.images, "shell-signer", "us-docker.pkg.dev/cloudrun/container/hello")

      resources {
        limits = {
          cpu    = "1"
          memory = "256Mi"
        }
        cpu_idle = true
      }

      env {
        name  = "KMS_KEY_VERSION"
        value = local.shell_ca_key_version
      }
      env {
        name  = "SHELL_ENVIRONMENT"
        value = var.environment
      }
      # The same list as the run.invoker grants below, checked again by the route.
      env {
        name  = "ALLOWED_CALLERS"
        value = join(",", var.shell_signer.callers)
      }
      # Logs (libs/logging): the names of the HMAC keys, read through libs/secrets (secrets.tf).
      env {
        name  = "GCP_PROJECT"
        value = var.project_id
      }
      dynamic "env" {
        for_each = local.log_hmac_env
        content {
          name  = env.key
          value = google_secret_manager_secret.log_hmac[env.value].secret_id
        }
      }
      dynamic "env" {
        for_each = local.axiom_env
        content {
          name  = env.key
          value = env.value
        }
      }

      # Every second: a developer waits for it (worker-shell.sh). The services only machines call look every 5 s.
      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 30
      }
    }
  }

  depends_on = [
    google_kms_crypto_key_iam_policy.shell_ca,
    google_secret_manager_secret_iam_member.log_hmac,
    google_secret_manager_secret_iam_member.axiom_ingest_token,
  ]
}

# The one Google Cloud permission a shell needs (CWA-5): run.invoker on this service. Today
# Joel's account; agents working for him use his gcloud sign-in.
resource "google_cloud_run_v2_service_iam_member" "shell_signer_callers" {
  for_each = local.shell_signer ? toset(var.shell_signer.callers) : toset([])

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.shell_signer[0].name
  role     = "roles/run.invoker"
  member   = "user:${each.value}"
}
