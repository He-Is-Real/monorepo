# Cloudflare API token for the cloudflare root's provider (the worker shell's tunnels and the
# Cloudflare One Client's settings; CWA-22, CWA-6 D), read ephemerally at plan/apply time and
# never written to state. OpenTofu owns the container; the value is human-supplied: Joel makes
# an account API token in Cloudflare and adds it as a new version (infra/terraform/README.md,
# "Cloudflare").
#
# Same shape as axiom.tf: tf-deployer applies the cloudflare root, so it may read this one secret
# (a grant on the secret, not the project). Here rather than in the gcp root so the deployer
# doesn't grant itself the read.
resource "google_secret_manager_secret" "cloudflare_api_token" {
  project   = google_project.this.project_id
  secret_id = "cloudflare-api-token"
  labels    = merge(local.labels, { component = "cloudflare" })

  replication {
    user_managed {
      replicas {
        location = var.region # GDPR: stays in the UK
      }
    }
  }

  depends_on = [google_project_service.this]
}

resource "google_secret_manager_secret_iam_member" "cloudflare_api_token_deployer" {
  project   = google_secret_manager_secret.cloudflare_api_token.project
  secret_id = google_secret_manager_secret.cloudflare_api_token.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.tf_deployer.member
}
