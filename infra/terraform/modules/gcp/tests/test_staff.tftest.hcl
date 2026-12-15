# The staff test accounts' addresses (test_staff.tf): in dev only, in London, and read by the
# dev-seed Job and CI's test job alone. Mock providers.

mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      email  = "mock-account@heisreal-dev.iam.gserviceaccount.com"
      name   = "projects/heisreal-dev/serviceAccounts/mock-account@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:mock-account@heisreal-dev.iam.gserviceaccount.com"
    }
  }
}
mock_provider "random" {}

variables {
  project_id               = "heisreal-dev"
  environment              = "dev"
  cluster_dns_domain       = "cluster.heisreal-dev.internal"
  ci_image_pusher_email    = "ci-image-pusher@heisreal-dev.iam.gserviceaccount.com"
  ci_snapshot_pusher_email = "ci-snapshot-pusher@heisreal-dev.iam.gserviceaccount.com"
  ci_dev_tester_email      = "ci-dev-tester@heisreal-dev.iam.gserviceaccount.com"
  web_origins              = ["https://web-abc-nw.a.run.app"]
  clerk_issuer             = "https://example.clerk.accounts.dev"
  clerk_jwt_public_key     = "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n"
  dev_seed                 = true
}

run "dev_has_both_in_london" {
  command = plan

  assert {
    condition     = toset(keys(google_secret_manager_secret.test_staff)) == toset(["test-moderator-email", "test-admin-email"])
    error_message = "Dev has the Moderator's and the Admin's address, nothing else."
  }
  assert {
    condition = alltrue([
      for s in google_secret_manager_secret.test_staff :
      s.replication[0].user_managed[0].replicas[0].location == "europe-west2"
    ])
    error_message = "The addresses stay in London."
  }
  assert {
    condition = toset(keys(google_secret_manager_secret_iam_member.test_staff)) == toset([
      "test-moderator-email/dev-seed", "test-moderator-email/ci-dev-tester",
      "test-admin-email/dev-seed", "test-admin-email/ci-dev-tester",
    ])
    error_message = "Only the dev-seed Job and ci-dev-tester read the addresses."
  }
}

run "none_without_dev_seed" {
  command = plan
  variables {
    dev_seed = false
  }

  assert {
    condition = (
      length(google_secret_manager_secret.test_staff) == 0 &&
      length(google_secret_manager_secret_version.test_staff) == 0 &&
      length(google_secret_manager_secret_iam_member.test_staff) == 0 &&
      length(google_secret_manager_secret_iam_member.dev_seed_clerk_key) == 0
    )
    error_message = "Without dev-seed there are no staff test addresses."
  }
}

run "refused_in_production" {
  command = plan
  variables {
    project_id  = "heisreal-prod"
    environment = "prod"
  }

  expect_failures = [var.dev_seed]
}
