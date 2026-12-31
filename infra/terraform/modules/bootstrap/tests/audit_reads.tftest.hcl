# Reading a secret, a stored object (backups, state) or using a key leaves a Google audit entry that
# names the identity, whoever it is, and the entry is stored in London. Mock providers, plan only: no
# Google access.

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

run "reads_are_recorded" {
  command = plan

  assert {
    condition = toset([for c in google_project_iam_audit_config.reads : c.service]) == toset([
      "cloudkms.googleapis.com",
      "secretmanager.googleapis.com",
      "storage.googleapis.com",
    ])
    error_message = "Reads are recorded for Secret Manager, Cloud Storage and Cloud KMS."
  }
  assert {
    condition = alltrue([
      for c in google_project_iam_audit_config.reads :
      c.project == "heisreal-dev" && [for l in c.audit_log_config : l.log_type] == ["DATA_READ"]
    ])
    error_message = "Each service records reads of contents (DATA_READ) and nothing else."
  }
  assert {
    condition = alltrue(flatten([
      for c in google_project_iam_audit_config.reads :
      [for l in c.audit_log_config : length(coalesce(l.exempted_members, [])) == 0]
    ]))
    error_message = "No identity is exempt."
  }
}

# The `_Default` sink sends what it takes to London (logs_in_london.tftest.hcl). Neither its filter nor
# an exclusion may drop these entries.
run "entries_are_kept" {
  command = plan

  assert {
    condition     = !strcontains(google_logging_project_sink.default.filter, "data_access")
    error_message = "The _Default sink takes the Data Access audit log."
  }
  assert {
    condition = alltrue([
      for e in google_logging_project_sink.default.exclusions :
      startswith(e.filter, "LOG_ID(\"run.googleapis.com/requests\") AND ")
    ])
    error_message = "The _Default sink's exclusions drop only Cloud Run request lines."
  }
}
