# Google's project-wide defaults (project_defaults.tf): OS Login is on; only the project's own two
# default service accounts can be managed, disabled or enabled, and one that is missing is never made.
# Mock providers, plan only: no Google access.

mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      email  = "mock-account@heisreal-dev.iam.gserviceaccount.com"
      name   = "projects/heisreal-dev/serviceAccounts/mock-account@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:mock-account@heisreal-dev.iam.gserviceaccount.com"
    }
  }
  mock_data "google_iam_policy" {
    defaults = { policy_data = "{\"bindings\":[]}" }
  }
}
mock_provider "google" {
  alias = "billing"
}

variables {
  project_id             = "heisreal-dev"
  project_name           = "He Is Real dev"
  environment            = "dev"
  org_id                 = "463617123121"
  billing_account        = "000000-000000-000000"
  github_repository      = "He-Is-Real/monorepo"
  github_repository_id   = "1"
  budget_amount          = 15
  budget_alert_fractions = [0.2]
  budget_alert_email     = "budget@example.com"
  developers             = ["user:dev@heisreal.today"]
}

run "os_login_on" {
  command = plan

  assert {
    condition = (
      google_compute_project_metadata_item.os_login.key == "enable-oslogin" &&
      google_compute_project_metadata_item.os_login.value == "TRUE"
    )
    error_message = "OS Login is on for the whole project."
  }
  assert {
    condition     = length(google_service_account.google_default) == 0
    error_message = "A new environment manages no default service account until it lists one."
  }
}

# The two accounts as they are in Google Cloud.
run "disabled_or_enabled" {
  command = plan
  variables {
    default_service_accounts_disabled = { compute = true, app_engine = false }
  }
  override_resource {
    target = google_project.this
    values = { number = "123456789012" }
  }
  override_resource {
    target = google_service_account.google_default["compute"]
    values = { email = "123456789012-compute@developer.gserviceaccount.com" }
  }
  override_resource {
    target = google_service_account.google_default["app_engine"]
    values = { email = "heisreal-dev@appspot.gserviceaccount.com" }
  }

  assert {
    condition = (
      google_service_account.google_default["compute"].disabled == true &&
      google_service_account.google_default["app_engine"].disabled == false
    )
    error_message = "Each account is disabled or enabled as listed."
  }
  assert {
    condition = (
      length(output.default_service_accounts) == 2 &&
      output.default_service_accounts["compute"] == "projects/heisreal-dev/serviceAccounts/123456789012-compute@developer.gserviceaccount.com" &&
      output.default_service_accounts["app_engine"] == "projects/heisreal-dev/serviceAccounts/heisreal-dev@appspot.gserviceaccount.com"
    )
    error_message = "The two addresses come from the project's number and id."
  }
}

# A missing account would be planned as a new one, at another address.
run "never_created" {
  command = plan
  variables {
    default_service_accounts_disabled = { compute = true, app_engine = true }
  }
  expect_failures = [
    google_service_account.google_default["compute"],
    google_service_account.google_default["app_engine"],
  ]
}

run "no_other_account" {
  command = plan
  variables {
    default_service_accounts_disabled = { "api-user@heisreal-dev.iam.gserviceaccount.com" = true }
  }
  expect_failures = [var.default_service_accounts_disabled]
}
