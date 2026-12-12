# The service rename: api-read -> api-public-read. These keep the state history,
# but the Cloud Run service name and the service account ID can't change in
# GCP, so the plan still replaces the service, its service account and their
# IAM bindings. Remove once every environment has applied them.

moved {
  from = google_service_account.api_read
  to   = google_service_account.api_public_read
}

moved {
  from = google_secret_manager_secret_iam_member.api_read
  to   = google_secret_manager_secret_iam_member.api_public_read
}

moved {
  from = google_cloud_run_v2_service.api_read
  to   = google_cloud_run_v2_service.api_public_read
}

moved {
  from = google_cloud_run_v2_service_iam_member.api_read_public
  to   = google_cloud_run_v2_service_iam_member.api_public_read_public
}

moved {
  from = google_cloud_run_v2_service_iam_member.api_read_invokers
  to   = google_cloud_run_v2_service_iam_member.api_public_read_invokers
}

# TC9: the media-jobs publisher grants became one per topic (media-jobs, transcribe-jobs). The
# existing grant keeps its place; only the transcribe-jobs grant is new. Remove once every
# environment has applied them.
moved {
  from = google_pubsub_topic_iam_member.api_user_media_jobs[0]
  to   = google_pubsub_topic_iam_member.api_user_media_jobs["media-jobs"]
}

moved {
  from = google_pubsub_topic_iam_member.result_writer_media_jobs[0]
  to   = google_pubsub_topic_iam_member.result_writer_media_jobs["media-jobs"]
}

moved {
  from = google_pubsub_topic_iam_member.housekeeping_media_jobs[0]
  to   = google_pubsub_topic_iam_member.housekeeping_media_jobs["media-jobs"]
}
