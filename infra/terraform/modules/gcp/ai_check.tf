# The AI check's queue (ticket 382 in the private repository): how a story, a test story or "Check
# again" reaches the service that asks the AI for its ratings.
#
#   api-user, api-admin, workflow ──▶ rating-jobs (topic, London only; ids only, never any words)
#   rating-jobs ──push, as rating-push──▶ workflow POST /v1/rating-jobs (apps/workflow/src/app/rating)
#   workflow ──▶ OpenRouter (the AI), then SurrealDB: one storyRating row
#
# var.ai_check is the one switch. While it is "off" nothing is published, and workflow can't even read
# OpenRouter's key. No dead letters and no job table: a job lost after an hour shows as a rating that
# couldn't be made, and staff can ask again.

locals {
  ai_check_publishers = local.media_ready ? {
    "api-user"  = google_service_account.signed_in_api["api-user"].member
    "api-admin" = google_service_account.signed_in_api["api-admin"].member
    "workflow"  = google_service_account.result_writer[0].member
  } : {}
  # What each of the three is told (libs/rating-queue).
  ai_check_env = local.media_ready ? {
    AI_CHECK          = var.ai_check
    RATING_JOBS_TOPIC = google_pubsub_topic.rating_jobs[0].name
  } : {}
}

resource "google_pubsub_topic" "rating_jobs" {
  count = local.media_ready ? 1 : 0

  project = var.project_id
  name    = "rating-jobs"
  labels  = merge(local.labels, { component = "ai-check" })

  message_storage_policy {
    allowed_persistence_regions = [var.region] # London only (UK data)
    enforce_in_transit          = true
  }
}

resource "google_pubsub_topic_iam_member" "rating_jobs_publishers" {
  for_each = local.ai_check_publishers

  project = var.project_id
  topic   = google_pubsub_topic.rating_jobs[0].name
  role    = "roles/pubsub.publisher"
  member  = each.value
}

# Who the push signs in as: it may call workflow and nothing else.
resource "google_service_account" "rating_push" {
  count = local.media_ready ? 1 : 0

  project      = var.project_id
  account_id   = "rating-push"
  display_name = "Pub/Sub: pushes rating-jobs to workflow"
}

resource "google_cloud_run_v2_service_iam_member" "result_writer_rating_push" {
  count = local.media_ready ? 1 : 0

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.result_writer[0].name
  role     = "roles/run.invoker"
  member   = google_service_account.rating_push[0].member
}

resource "google_pubsub_subscription" "rating_jobs" {
  count = local.media_ready ? 1 : 0

  project = var.project_id
  name    = "workflow-rating-jobs"
  topic   = google_pubsub_topic.rating_jobs[0].id
  labels  = merge(local.labels, { component = "ai-check" })

  # A test run sends up to 70 at once and workflow calls the AI for 4 at a time, so the last ones
  # wait for their turn: Pub/Sub's longest, and workflow's own request timeout.
  ack_deadline_seconds       = 600
  message_retention_duration = "3600s"

  expiration_policy {
    ttl = ""
  }
  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }

  push_config {
    push_endpoint = "${google_cloud_run_v2_service.result_writer[0].uri}/v1/rating-jobs"
    oidc_token {
      service_account_email = google_service_account.rating_push[0].email
      audience              = google_cloud_run_v2_service.result_writer[0].uri
    }
  }

  depends_on = [google_cloud_run_v2_service_iam_member.result_writer_rating_push]
}

# The openrouter root makes this secret; only workflow reads it, and only while the switch is on.
resource "google_secret_manager_secret_iam_member" "result_writer_openrouter_key" {
  count = local.media_ready && var.ai_check != "off" ? 1 : 0

  project   = var.project_id
  secret_id = "openrouter-ai-check-key"
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.result_writer[0].member
}
