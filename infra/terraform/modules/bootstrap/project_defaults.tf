# Google's own project-wide defaults. Here rather than in the gcp root because they belong to the
# project, and only developers apply this root (tf-deployer may not change project metadata).

# One key only: google_compute_project_metadata would own the whole map and remove the key GKE
# writes there. Autopilot manages its own nodes, so this is for any virtual machine made later.
resource "google_compute_project_metadata_item" "os_login" {
  project = google_project.this.project_id
  key     = "enable-oslogin"
  value   = "TRUE"

  depends_on = [google_project_service.this]
}

# Google's two default accounts, for Compute Engine and for App Engine. Their addresses come from the
# project itself, so no other account can be named here.
locals {
  default_service_account_emails = {
    compute    = "${google_project.this.number}-compute@developer.gserviceaccount.com"
    app_engine = "${google_project.this.project_id}@appspot.gserviceaccount.com"
  }
}

# Adopted by the import block in the live root, never made here. Never deleted: that can't be undone
# after 30 days. To undo, set the account to false in default_service_accounts_disabled and apply;
# removing its line only makes OpenTofu forget it, and the account stays as it is.
resource "google_service_account" "google_default" {
  for_each = var.default_service_accounts_disabled

  project = google_project.this.project_id
  # Required, but never used: the provider refuses the Compute Engine account's real id, which starts
  # with a digit.
  account_id = "adopted-never-created"
  disabled   = each.value

  lifecycle {
    ignore_changes  = [account_id, display_name, description]
    prevent_destroy = true
    destroy         = false

    # The provider knows a new account's address while planning, so an account that is missing in
    # Google Cloud fails the plan instead of being made under the id above. This check needs nothing
    # else: in a new project, the number the next one compares with is known only after the apply.
    postcondition {
      condition     = !startswith(self.email, "adopted-never-created@")
      error_message = "Google's ${each.key} default service account isn't imported, and OpenTofu must not make one. Add the import block (live/dev/bootstrap/main.tf), or take it out of default_service_accounts_disabled."
    }
    postcondition {
      condition     = self.email == local.default_service_account_emails[each.key]
      error_message = "Google's ${each.key} default service account doesn't exist or isn't imported, and OpenTofu must not make one. Restore it (gcloud iam service-accounts undelete, within 30 days), or take it out of default_service_accounts_disabled."
    }
  }
}
