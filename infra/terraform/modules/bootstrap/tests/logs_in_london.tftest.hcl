# D101: the project's logs are stored in London for 30 days, and moving them changes nothing
# else: the _Default sink still takes every log except Google's audit logs (the _Required
# sink's). Mock providers: no Google access.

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

# plan only: the PREVENT deletion policies would stop the test from cleaning up after an apply.
run "logs_in_london" {
  command = plan

  assert {
    condition = (
      google_logging_project_bucket_config.default.location == "europe-west2" &&
      google_logging_project_bucket_config.default.retention_days == 30
    )
    error_message = "The _Default sink's bucket is in London and keeps 30 days."
  }
  assert {
    condition     = google_logging_project_sink.default.destination == "logging.googleapis.com/projects/heisreal-dev/locations/europe-west2/buckets/default-europe-west2"
    error_message = "The _Default sink writes to the London bucket."
  }
  assert {
    condition = google_logging_project_sink.default.filter == join(" AND ", [
      "NOT LOG_ID(\"cloudaudit.googleapis.com/activity\")",
      "NOT LOG_ID(\"externalaudit.googleapis.com/activity\")",
      "NOT LOG_ID(\"cloudaudit.googleapis.com/system_event\")",
      "NOT LOG_ID(\"externalaudit.googleapis.com/system_event\")",
      "NOT LOG_ID(\"cloudaudit.googleapis.com/access_transparency\")",
      "NOT LOG_ID(\"externalaudit.googleapis.com/access_transparency\")",
    ])
    error_message = "The _Default sink keeps Google's filter: everything except the audit logs."
  }
}

# Search words never sit beside a visitor's IP in the request log (LG-2g), and no other address
# can be hidden from it.
run "search_addresses_not_stored" {
  command = plan

  assert {
    condition = alltrue([for path in [
      "/stories?q=hope",
      "/stories?sort=newest&theme=hope",
      "/moderation?state=draft&q=hope",
      "/v1/stories?q=hope",
      "/v1/moderation/stories?theme=hope",
      "/admin/block-list?q-emails=a%40example.com",
      "/admin/block-list?ip=203.0.113.7&q-ips=203",
      "/admin/block-list?ip=203.0.113.7",
      "/admin/block-list?%71%2Demails=a%40example.com",
      "/admin/block-list/?q%2Dips=203",
      "/sign-in?redirect_url=%2Fstories%3Fq%3Dhope",
      "/sign-in?redirect_url=/stories?q=hope",
      "/sign-in?redirect_url=%2Fmoderation%3Fstate%3Ddraft%26%2571%3Dhope",
      "/sign-in?redirect_url=%2Fstories%3Fsort%3Dnewest",
      "/sign-in?a=1&redirect_url=%2Fstories%3Fq%3Dhope",
      "/consent/terms?redirect_url=%2Fstories%3Fq%3Dhope",
      "/sign-in?redirect_url=%2Fadmin%2Fblock-list%3Fip%3D203.0.113.7",
      "/sign-in?redirect_url=/admin/block-list/?ip=203.0.113.7",
      "/consent/terms?redirect_url=%2Fadmin%2Fblock-list%3Fip%3D203.0.113.7",
      "/sign-in?redirect_url=%2Fconsent%2Fterms%3Fredirect_url%3D%252Fadmin%252Fblock-list%253Fip%253D203.0.113.7",
      "/sign-in?redirect_url=%2Fconsent%2Fterms%3Fredirect_url%3D%252Fstories%253Ftheme%253Dhope",
      ] : length(regexall(
        regex("requestUrl=~\"([^\"]*)\"", google_logging_project_sink.default.exclusions[0].filter)[0],
        "https://heisreal.example${path}",
    )) == 1])
    error_message = "Every search address is left out of the request log."
  }
  assert {
    condition = alltrue([for path in [
      "/stories",
      "/stories?sort=newest",
      "/about?q=hope",
      "/stories/a-story?ref=share",
      "/admin/block-list",
      "/admin/block-lists?q=hope",
      "/admin/staff?q-emails=a",
      "/sign-in",
      "/sign-in?q=hope",
      "/sign-in?redirect_url=%2Fabout",
      "/sign-in?redirect_url=%2Fabout%3Fq%3Dprobe",
      "/sign-in?redirect_url=%2Fstories",
      "/sign-in?note=%2Fstories%3Fq%3Dhope",
      "/sign-in?redirect_url=%2Fabout&note=%2Fstories%3Fq%3Dhope",
      "/sign-in?redirect_url=%2Fstories%2Fa-story%3Fref%3Dshare",
      "/sign-in?redirect_url=%2Fadmin%2Fblock-list",
      "/consent/terms?redirect_url=%2Fadmin%2Fblock-list",
      ] : length(regexall(
        regex("requestUrl=~\"([^\"]*)\"", google_logging_project_sink.default.exclusions[0].filter)[0],
        "https://heisreal.example${path}",
    )) == 0])
    error_message = "Every other address stays in the request log."
  }
}

# Everything bootstrap creates is in London: no other region is accepted (D119's interim guard).
run "region_only_london" {
  command = plan
  variables {
    region = "europe-west1"
  }
  expect_failures = [var.region]
}
