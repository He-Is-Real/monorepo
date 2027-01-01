# OpenRouter management key for the openrouter root's provider (the AI check, Joel 2027-01-01),
# read ephemerally at plan/apply time and never written to state. OpenTofu owns the container; the
# value is human-supplied: Joel makes a management key `heisreal-terraform` in OpenRouter and adds
# it as a new version.
#
# Same shape as stripe.tf: tf-deployer applies the openrouter root, so it may read this one secret
# (a grant on the secret, not the project). tf-deployer is available to CI only on main
# (deploy_gate), so pull requests never plan openrouter. Here rather than in the gcp root so the
# deployer doesn't grant itself the read.
resource "google_secret_manager_secret" "openrouter_management_key" {
  project   = google_project.this.project_id
  secret_id = "openrouter-management-key"
  labels    = merge(local.labels, { component = "openrouter" })

  replication {
    user_managed {
      replicas {
        location = var.region # GDPR: stays in the UK
      }
    }
  }

  depends_on = [google_project_service.this]
}

resource "google_secret_manager_secret_iam_member" "openrouter_management_key_deployer" {
  project   = google_secret_manager_secret.openrouter_management_key.project
  secret_id = google_secret_manager_secret.openrouter_management_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.tf_deployer.member
}
