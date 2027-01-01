# api-user and api-admin on Cloud Run (M2 prerequisite): the signed-in person's own API and the
# moderation API. Same shape as api-public-read (scale to zero, capped, Direct VPC egress to
# SurrealDB on GKE), but every route needs a Clerk session token, verified in the app against
# the pinned key (task 0.5). Each has its own runtime service account, which may read
# only its own database password, and signs in as its own service record. Verification
# is offline. api-user reads Clerk's secret key for erasure, api-admin for staff roles (secrets.tf).

locals {
  signed_in_apis = {
    "api-user" = {
      db_user       = "api_user"
      password_name = "surreal-api-user-password"
    }
    "api-admin" = {
      db_user       = "api_admin"
      password_name = "surreal-api-admin-password"
    }
  }
}

resource "google_service_account" "signed_in_api" {
  for_each = local.signed_in_apis

  project      = var.project_id
  account_id   = each.key
  display_name = "Cloud Run: ${each.key}"
}

resource "google_secret_manager_secret_iam_member" "signed_in_api" {
  for_each = local.signed_in_apis

  project   = var.project_id
  secret_id = google_secret_manager_secret.surreal[each.value.password_name].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.signed_in_api[each.key].member
}

resource "google_cloud_run_v2_service" "signed_in_api" {
  for_each = local.signed_in_apis

  project             = var.project_id
  name                = each.key
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = var.run_deletion_protection
  labels              = local.labels

  # Public = Cloud Run skips the invoker check, as for api-public-read (not an allUsers binding:
  # the org's domain-restricted sharing refuses those). The browser calls these directly,
  # so Cloud Run's own IAM can't be the gate; the app refuses any request without a valid Clerk
  # session token, except /health.
  invoker_iam_disabled = var.signed_in_apis_public

  template {
    service_account = google_service_account.signed_in_api[each.key].email

    scaling {
      min_instance_count = 0
      max_instance_count = var.signed_in_apis_max_instances
    }

    vpc_access {
      network_interfaces {
        network    = google_compute_network.this.id
        subnetwork = google_compute_subnetwork.run.id
      }
      egress = "PRIVATE_RANGES_ONLY"
    }

    containers {
      image = lookup(var.images, each.key, "us-docker.pkg.dev/cloudrun/container/hello")

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle = true # only billed while handling requests
      }

      env {
        name  = "GCP_PROJECT"
        value = var.project_id
      }
      env {
        name  = "SURREAL_URL"
        value = "ws://${local.surrealdb_host}:8000"
      }
      env {
        name  = "SURREAL_NAMESPACE"
        value = "heisreal"
      }
      env {
        name  = "SURREAL_DATABASE"
        value = "main"
      }
      # Signs in as service:<db_user> through DEFINE ACCESS svc.
      env {
        name  = "SURREAL_USER"
        value = each.value.db_user
      }
      env {
        name  = "SURREAL_PASSWORD_SECRET"
        value = each.value.password_name
      }
      # Task 0.5: Clerk session tokens, verified offline. All public values.
      env {
        name  = "CLERK_ISSUER"
        value = var.clerk_issuer
      }
      # One line with \n escapes (libs/auth accepts both forms).
      env {
        name  = "CLERK_JWT_PUBLIC_KEY"
        value = replace(trimspace(var.clerk_jwt_public_key), "\n", "\\n")
      }
      # The token's azp must be one of web's origins, the only page that signs people in.
      env {
        name  = "CLERK_AUTHORIZED_PARTIES"
        value = join(",", var.web_origins)
      }
      # The browser may call it from web's origins only.
      env {
        name  = "CORS_ALLOWED_ORIGINS"
        value = join(",", var.web_origins)
      }
      # Logs (libs/logging): the names of the HMAC keys (`hk1:`, and `hs1:` for who searched);
      # the values come through libs/secrets at start-up (secrets.tf).
      dynamic "env" {
        for_each = local.log_hmac_env
        content {
          name  = env.key
          value = google_secret_manager_secret.log_hmac[env.value].secret_id
        }
      }
      # Logs also go to Axiom: dataset, edge domain and the token's secret name (secrets.tf).
      dynamic "env" {
        for_each = local.axiom_env
        content {
          name  = env.key
          value = env.value
        }
      }
      # The AI check (ai_check.tf): both ask for ratings on rating-jobs while its switch allows it.
      dynamic "env" {
        for_each = local.ai_check_env
        content {
          name  = env.key
          value = env.value
        }
      }
      # Hearts (M2): api-user signs the media links on favourites' cards like api-public-read
      # (signed, expiring links). Uploads (M2 plan PR 7): it creates and signs Stream uploads with the library key;
      # images (PR 10): it signs S3 presigned PUTs with the images zone's password.
      # Erasure (PR 11): Clerk's secret key deletes the person at Clerk, and the webhook's signing
      # secret verifies user.deleted; both are read when first needed, so a secret without a
      # version yet turns off only that. Secret names, never values; secrets.tf (Clerk) and the
      # bunny root grant the access.
      # Moderation (M3 plan PR 1): api-admin signs moderators' one-hour player and picture
      # links with the same two token auth keys (the bunny root grants the access).
      # Staff roles (M3): api-admin writes them to Clerk with its secret key, named here
      # (never the value), read when first needed; the baseline admins on each start.
      dynamic "env" {
        for_each = each.key == "api-admin" ? {
          CLERK_SECRET_KEY_SECRET = google_secret_manager_secret.clerk_secret_key.secret_id
        } : {}
        content {
          name  = env.key
          value = env.value
        }
      }
      # An Admin's Delete (Joel 2026-11-14): api-admin deletes the story's videos with the
      # library key and its picture folder with the images zone's password, at once (names,
      # never values; the bunny root's stream_key_readers and storage_password_readers grants).
      dynamic "env" {
        for_each = each.key != "api-admin" ? {} : merge(
          var.api_admin_media_signing ? local.api_public_read_media_env : {},
          var.api_admin_story_deletes ? {
            BUNNY_STREAM_LIBRARY_ID       = var.api_public_read_media.stream_library_id
            BUNNY_STREAM_API_KEY_SECRET   = "bunny-stream-api-key"
            BUNNY_STORAGE_ZONE            = var.api_user_image_uploads.storage_zone
            BUNNY_STORAGE_S3_HOST         = var.api_user_image_uploads.s3_host
            BUNNY_STORAGE_S3_REGION       = var.api_user_image_uploads.s3_region
            BUNNY_STORAGE_PASSWORD_SECRET = var.api_user_image_uploads.password_secret
          } : {},
        )
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = each.key != "api-user" ? {} : merge(
          {
            CLERK_SECRET_KEY_SECRET     = google_secret_manager_secret.clerk_secret_key.secret_id
            CLERK_WEBHOOK_SECRET_SECRET = google_secret_manager_secret.clerk_webhook_signing_secret.secret_id
          },
          # Download my data's story-page links: the same origin web uses (web.tf).
          var.web_site_url == "" ? {} : { SITE_URL = var.web_site_url },
          var.api_user_media_signing ? local.api_public_read_media_env : {},
          var.api_user_uploads ? {
            BUNNY_STREAM_LIBRARY_ID     = var.api_public_read_media.stream_library_id
            BUNNY_STREAM_API_KEY_SECRET = "bunny-stream-api-key"
          } : {},
          # Media ready (media.tf): Bunny's webhook is checked with the library's read-only key
          # and queued on media-jobs; transcribe jobs go to transcribe-jobs (TC9).
          var.media_ready == null ? {} : {
            BUNNY_STREAM_LIBRARY_ID          = var.api_public_read_media.stream_library_id
            BUNNY_STREAM_READONLY_KEY_SECRET = var.media_ready.readonly_key_secret
            MEDIA_JOBS_TOPIC                 = "media-jobs"
            TRANSCRIBE_JOBS_TOPIC            = "transcribe-jobs"
          },
          var.api_user_image_uploads == null ? {} : {
            BUNNY_STORAGE_ZONE            = var.api_user_image_uploads.storage_zone
            BUNNY_STORAGE_S3_HOST         = var.api_user_image_uploads.s3_host
            BUNNY_STORAGE_S3_REGION       = var.api_user_image_uploads.s3_region
            BUNNY_STORAGE_PASSWORD_SECRET = var.api_user_image_uploads.password_secret
          },
        )
        content {
          name  = env.key
          value = env.value
        }
      }

      # As for api-public-read: ready = the port is open, once the app has passed its start-up
      # checks (every route's role policy). It doesn't wait for the database (SurrealDB on Spot):
      # until connected, routes answer 503 service_restarting.
      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 30
      }
    }
  }

  lifecycle {
    # Without these the app refuses to start, so the apply would fail on the revision instead.
    precondition {
      condition     = length(var.web_origins) > 0
      error_message = "${each.key} needs web_origins: its Clerk authorized parties and CORS origins."
    }
  }

  depends_on = [
    google_secret_manager_secret_iam_member.signed_in_api,
    google_secret_manager_secret_iam_member.api_user_clerk,
    google_secret_manager_secret_iam_member.api_admin_clerk_key,
    google_secret_manager_secret_iam_member.log_hmac,
    google_secret_manager_secret_iam_member.axiom_ingest_token,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "signed_in_api_invokers" {
  for_each = var.signed_in_apis_public ? {} : {
    for pair in setproduct(keys(local.signed_in_apis), var.signed_in_apis_invokers) :
    "${pair[0]} ${pair[1]}" => { service = pair[0], member = pair[1] }
  }

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.signed_in_api[each.value.service].name
  role     = "roles/run.invoker"
  member   = each.value.member
}
