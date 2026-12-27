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

# Google makes these accounts when the Compute Engine API is enabled. Never deleted: that can't be
# undone after 30 days. To undo, set the account to "enable" and apply; removing its line changes
# nothing in Google Cloud.
#
# A command, because the provider (8.9.0) can't do it: google_project_default_service_accounts
# finds accounts by display name and silently skips "Default compute service account", and
# google_service_account refuses an account id that starts with a digit.
resource "terraform_data" "default_service_account" {
  for_each = var.default_service_accounts

  triggers_replace = [each.key, each.value]

  provisioner "local-exec" {
    command = "gcloud iam service-accounts \"$ACTION\" \"$ACCOUNT\" --project=\"$PROJECT\" --quiet"
    environment = {
      ACTION  = each.value
      ACCOUNT = each.key
      PROJECT = google_project.this.project_id
    }
  }

  depends_on = [google_project_service.this]
}

# terraform_data doesn't notice a change made elsewhere, so every plan compares the real accounts.
check "default_service_accounts" {
  data "google_service_accounts" "all" {
    project    = google_project.this.project_id
    depends_on = [terraform_data.default_service_account]
  }

  assert {
    condition = alltrue([
      for email, action in var.default_service_accounts : contains([
        for account in data.google_service_accounts.all.accounts : account.disabled if account.email == email
      ], action == "disable")
    ])
    error_message = "A default service account is not in the state default_service_accounts asks for. Apply bootstrap with -replace='module.bootstrap.terraform_data.default_service_account[\"<email>\"]'."
  }
}
