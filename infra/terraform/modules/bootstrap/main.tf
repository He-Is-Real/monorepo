locals {
  labels = {
    app         = "heisreal"
    environment = var.environment
    managed-by  = "terraform"
  }

  # Everything the platform uses. Enabled here so later roots never need
  # service-usage admin rights.
  services = [
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudbilling.googleapis.com",
    "cloudkms.googleapis.com", # state and plan encryption (kms.tf)
    "cloudquotas.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "cloudscheduler.googleapis.com", # starts the nightly housekeeping Job (modules/gcp/housekeeping.tf)
    "compute.googleapis.com",
    "container.googleapis.com",
    "dns.googleapis.com",
    "essentialcontacts.googleapis.com", # who gets Google's notices (modules/org, live/org)
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "orgpolicy.googleapis.com",            # the organisation's policies (modules/org, live/org)
    "policytroubleshooter.googleapis.com", # IAM checks (README, Bunny.net)
    "pubsub.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "serviceusage.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ]
}

# The project itself (created by hand on 2026-09-27, adopted via an import block
# in the live root). Billing is linked here; it is never unlinked by automation.
# dev's default network was imported and destroyed (README, "Bootstrapping a new environment");
# `gcloud compute networks list` shows only heisreal-dev (26 December 2026). This resource does
# not set auto_create_network = false: a new project gets a default network unless whoever
# creates it adds that, as the README's step 1 says (security-scan.yml).
#trivy:ignore:GCP-0010
resource "google_project" "this" {
  project_id      = var.project_id
  name            = var.project_name
  org_id          = var.org_id
  billing_account = var.billing_account
  labels          = local.labels
  deletion_policy = "PREVENT"

  lifecycle {
    ignore_changes = [auto_create_network] # creation-time only
  }
}

resource "google_project_service" "this" {
  for_each = toset(local.services)

  project            = google_project.this.project_id
  service            = each.value
  disable_on_destroy = false
}
