# Google's project-wide defaults (project_defaults.tf): OS Login is on, and a default service account
# can't be deleted. Mock providers, plan only: no gcloud call.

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
}

run "only_disable_or_enable" {
  command = plan
  variables {
    default_service_accounts = { "1-compute@developer.gserviceaccount.com" = "delete" }
  }
  expect_failures = [var.default_service_accounts]
}
