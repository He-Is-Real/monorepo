# The dev-seed Job's private dataset (dev_seed.tf): a private London bucket only the Job reads, the
# repository's dataset unless an execution says otherwise, and who may start the Job. Mock providers.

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
mock_provider "random" {}

override_resource {
  target = google_service_account.dev_seed[0]
  values = {
    email  = "dev-seed@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/dev-seed@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:dev-seed@heisreal-dev.iam.gserviceaccount.com"
  }
}

variables {
  project_id               = "heisreal-dev"
  environment              = "dev"
  cluster_dns_domain       = "cluster.heisreal-dev.internal"
  ci_image_pusher_email    = "ci-image-pusher@heisreal-dev.iam.gserviceaccount.com"
  ci_snapshot_pusher_email = "ci-snapshot-pusher@heisreal-dev.iam.gserviceaccount.com"
  ci_dev_seeder_email      = "ci-dev-seeder@heisreal-dev.iam.gserviceaccount.com"
  web_origins              = ["https://web-abc-nw.a.run.app"]
  clerk_issuer             = "https://example.clerk.accounts.dev"
  clerk_jwt_public_key     = "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n"
  dev_seed                 = true
}

run "private_dataset_is_read_by_the_job_alone" {
  command = apply

  assert {
    condition = (
      google_storage_bucket.dev_seed_private[0].name == "heisreal-dev-seed-private" &&
      upper(google_storage_bucket.dev_seed_private[0].location) == "EUROPE-WEST2" &&
      google_storage_bucket.dev_seed_private[0].uniform_bucket_level_access == true &&
      google_storage_bucket.dev_seed_private[0].public_access_prevention == "enforced"
    )
    error_message = "The private dataset's bucket: London, uniform access, never public."
  }
  assert {
    condition = (
      length(data.google_iam_policy.dev_seed_private[0].binding) == 1 &&
      one(data.google_iam_policy.dev_seed_private[0].binding).role == "roles/storage.objectViewer" &&
      one(data.google_iam_policy.dev_seed_private[0].binding).members == toset(["serviceAccount:dev-seed@heisreal-dev.iam.gserviceaccount.com"]) &&
      google_storage_bucket_iam_policy.dev_seed_private[0].bucket == "heisreal-dev-seed-private"
    )
    error_message = "Only the dev-seed Job reads the private dataset (authoritative bucket policy), so no CI identity does."
  }
}

run "the_repository_dataset_is_the_default" {
  command = plan

  assert {
    condition = {
      for e in google_cloud_run_v2_job.dev_seed[0].template[0].template[0].containers[0].env :
      e.name => e.value if contains(["DEV_SEED_DATASET", "DEV_SEED_PRIVATE_BUCKET"], e.name)
      } == {
      DEV_SEED_DATASET        = "repo"
      DEV_SEED_PRIVATE_BUCKET = "heisreal-dev-seed-private"
    }
    error_message = "The Job loads the repository's dataset unless an execution says private, and knows the bucket."
  }
}

run "ci_dev_seeder_starts_this_job_only" {
  command = plan

  assert {
    condition = (
      toset(keys(google_cloud_run_v2_job_iam_member.ci_dev_seeder)) == toset(["roles/run.jobsExecutorWithOverrides", "roles/run.viewer"]) &&
      alltrue([for m in google_cloud_run_v2_job_iam_member.ci_dev_seeder :
      m.name == "dev-seed" && m.member == "serviceAccount:ci-dev-seeder@heisreal-dev.iam.gserviceaccount.com"])
    )
    error_message = "ci-dev-seeder starts the dev-seed Job, choosing its dataset, and watches it; no other Job."
  }
}

run "nothing_without_dev_seed" {
  command = plan
  variables {
    dev_seed = false
  }

  assert {
    condition = (
      length(google_storage_bucket.dev_seed_private) == 0 &&
      length(google_storage_bucket_iam_policy.dev_seed_private) == 0
    )
    error_message = "Without dev-seed there is no private dataset bucket."
  }
}
