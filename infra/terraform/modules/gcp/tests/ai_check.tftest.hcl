# The AI check's queue: ids stay in London, only its own push account is added to who may call
# workflow, and with the switch off workflow can't read OpenRouter's key. Mock providers.

mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      email  = "mock-account@heisreal-dev.iam.gserviceaccount.com"
      name   = "projects/heisreal-dev/serviceAccounts/mock-account@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:mock-account@heisreal-dev.iam.gserviceaccount.com"
    }
  }
  mock_data "google_project" {
    defaults = { number = "123456789012" }
  }
  # The mock can't make IAM policy JSON.
  mock_data "google_iam_policy" {
    defaults = { policy_data = "{\"bindings\":[]}" }
  }
}
mock_provider "random" {}

override_resource {
  target = google_service_account.media_worker
  values = {
    email  = "media-worker@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/media-worker@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:media-worker@heisreal-dev.iam.gserviceaccount.com"
  }
}
override_resource {
  target = google_service_account.result_writer
  values = {
    email  = "workflow@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/workflow@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:workflow@heisreal-dev.iam.gserviceaccount.com"
  }
}

override_resource {
  target = google_service_account.rating_push
  values = {
    email  = "rating-push@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/rating-push@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:rating-push@heisreal-dev.iam.gserviceaccount.com"
  }
}
override_resource {
  target = google_cloud_run_v2_service.result_writer
  values = { uri = "https://workflow-abc-nw.a.run.app" }
}

variables {
  project_id               = "heisreal-dev"
  environment              = "dev"
  cluster_dns_domain       = "cluster.heisreal-dev.internal"
  ci_image_pusher_email    = "ci-image-pusher@heisreal-dev.iam.gserviceaccount.com"
  ci_snapshot_pusher_email = "ci-snapshot-pusher@heisreal-dev.iam.gserviceaccount.com"
  web_origins              = ["https://web-abc-nw.a.run.app"]
  clerk_issuer             = "https://example.clerk.accounts.dev"
  clerk_jwt_public_key     = "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n"
  api_public_read_media = {
    stream_library_id   = "789855"
    stream_cdn_hostname = "vz-example.b-cdn.net"
    images_cdn_hostname = "example-images.b-cdn.net"
  }
  housekeeping = {}
  media_ready = {
    worker_impersonators = ["user:joel@heisreal.today"]
  }
}

run "off_unless_set" {
  command = plan

  assert {
    condition     = length(google_secret_manager_secret_iam_member.result_writer_openrouter_key) == 0
    error_message = "With the switch off, workflow can't read OpenRouter's key."
  }
  assert {
    condition = alltrue([for s in [
      google_cloud_run_v2_service.result_writer[0],
      google_cloud_run_v2_service.signed_in_api["api-user"],
      google_cloud_run_v2_service.signed_in_api["api-admin"],
    ] : contains([for e in s.template[0].containers[0].env : "${e.name}=${e.value}"], "AI_CHECK=off")])
    error_message = "All three services are told the switch is off."
  }
}

run "jobs_reach_workflow_as_their_own_account" {
  command = apply

  assert {
    condition = (
      google_pubsub_topic.rating_jobs[0].message_storage_policy[0].allowed_persistence_regions == toset(["europe-west2"]) &&
      google_pubsub_topic.rating_jobs[0].message_storage_policy[0].enforce_in_transit == true
    )
    error_message = "The jobs are stored in London only, enforced in transit too."
  }
  assert {
    condition = (
      google_pubsub_subscription.rating_jobs[0].push_config[0].push_endpoint == "https://workflow-abc-nw.a.run.app/v1/rating-jobs" &&
      google_pubsub_subscription.rating_jobs[0].push_config[0].oidc_token[0].service_account_email == "rating-push@heisreal-dev.iam.gserviceaccount.com" &&
      google_pubsub_subscription.rating_jobs[0].push_config[0].oidc_token[0].audience == "https://workflow-abc-nw.a.run.app"
    )
    error_message = "Pub/Sub pushes each job to workflow, signed in as rating-push."
  }
  assert {
    condition = (
      google_cloud_run_v2_service_iam_member.result_writer_rating_push[0].member == "serviceAccount:rating-push@heisreal-dev.iam.gserviceaccount.com" &&
      google_cloud_run_v2_service_iam_member.result_writer_rating_push[0].role == "roles/run.invoker"
    )
    error_message = "rating-push may call workflow."
  }
  assert {
    condition = (
      toset(keys(google_pubsub_topic_iam_member.rating_jobs_publishers)) == toset(["api-user", "api-admin", "workflow"]) &&
      alltrue([for g in google_pubsub_topic_iam_member.rating_jobs_publishers : g.role == "roles/pubsub.publisher" && g.topic == "rating-jobs"])
    )
    error_message = "Only the three services that ask for ratings may publish them."
  }
}

run "on_lets_workflow_alone_read_the_key" {
  command = plan
  variables {
    ai_check = "test-stories"
  }

  assert {
    condition = (
      google_secret_manager_secret_iam_member.result_writer_openrouter_key[0].secret_id == "openrouter-ai-check-key" &&
      google_secret_manager_secret_iam_member.result_writer_openrouter_key[0].member == "serviceAccount:workflow@heisreal-dev.iam.gserviceaccount.com"
    )
    error_message = "workflow reads OpenRouter's key once the switch is on."
  }
}

run "no_other_word" {
  command = plan
  variables {
    ai_check = "on"
  }
  expect_failures = [var.ai_check]
}
