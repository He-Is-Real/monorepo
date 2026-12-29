# web (Next.js, apps/web) on Cloud Run: same image pattern and scaling as
# the APIs. It server-renders from api-public-read only, so it has no VPC
# access and no database login. Its secrets are the website key for
# api-public-read's rate limits (secrets.tf) and the logs' HMAC keys
# (`log-hmac`, `log-search-hmac`); its service account may read only those (Stripe's publishable key
# and Buy Button IDs are public by design).
# Public since the walking-skeleton page (0.9), together with api-public-read
# (the browser calls it directly).

resource "google_service_account" "web" {
  project      = var.project_id
  account_id   = "run-web" # account IDs need 6+ characters
  display_name = "Cloud Run: web"
}

locals {
  web_bunny_env = merge(
    var.api_public_read_media == null ? {} : {
      BUNNY_STREAM_CDN_URL = "https://${var.api_public_read_media.stream_cdn_hostname}"
      BUNNY_IMAGES_CDN_URL = "https://${var.api_public_read_media.images_cdn_hostname}"
    },
    var.api_user_image_uploads == null ? {} : {
      BUNNY_STORAGE_URL = "https://${var.api_user_image_uploads.s3_host}"
    },
  )
}

resource "google_cloud_run_v2_service" "web" {
  project             = var.project_id
  name                = "web"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = var.run_deletion_protection
  labels              = local.labels

  # Public = Cloud Run skips the invoker check. Not an allUsers binding: the
  # org's domain-restricted sharing refuses those (README "Lessons learned").
  invoker_iam_disabled = var.web_public

  template {
    service_account = google_service_account.web.email

    scaling {
      min_instance_count = 0
      max_instance_count = var.web_max_instances
    }

    containers {
      image = lookup(var.images, "web", "us-docker.pkg.dev/cloudrun/container/hello")

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle = true # only billed while handling requests
      }

      # Read at request time by apps/web/src/lib/config.ts. Server-side only:
      # the browser's own calls to the APIs arrive with 0.9.
      env {
        name  = "API_PUBLIC_READ_URL"
        value = google_cloud_run_v2_service.api_public_read.uri
      }

      # api-user's origin for the browser's own calls: handed to the browser, which
      # sends the Clerk token itself. web's server never calls api-user.
      env {
        name  = "API_USER_URL"
        value = google_cloud_run_v2_service.signed_in_api["api-user"].uri
      }

      # api-admin's origin for the browser's own calls, as for api-user (moderation and
      # policy uploads). web's server never calls api-admin.
      env {
        name  = "API_ADMIN_URL"
        value = google_cloud_run_v2_service.signed_in_api["api-admin"].uri
      }

      # Public: read at request time and handed to Clerk in the browser,
      # which is the only place Clerk runs. web's server holds no Clerk secret.
      env {
        name  = "CLERK_PUBLISHABLE_KEY"
        value = var.clerk_publishable_key
      }

      # Indexing is an explicit opt-in (web_indexing; refused in dev): anything but "allow"
      # means X-Robots-Tag and a robots meta tag say noindex, robots.txt disallows everything
      # and there's no sitemap.
      env {
        name  = "INDEXING"
        value = var.web_indexing ? "allow" : "deny"
      }

      # Read only by images built before #65 (the old switch); keeps them noindex during the
      # rollout. Remove once every environment runs a newer image.
      env {
        name  = "ROBOTS_NOINDEX"
        value = tostring(!var.web_indexing)
      }

      # The public origin: canonical URLs, Open Graph, JSON-LD, robots.txt and the sitemap.
      # Indexing needs it and web_indexing (Go live).
      env {
        name  = "SITE_URL"
        value = var.web_site_url
      }

      # Which column of apps/web/src/page-cache.config.ts this deployment uses (page caching,
      # Joel 2026-11-21): how long the server keeps each public page. Unset or unknown = none.
      env {
        name  = "SITE_ENVIRONMENT"
        value = var.environment
      }

      # Donations through Stripe's Buy Buttons on /donate (Joel, 2026-10-29): public values the
      # browser hands to Stripe's script. Empty = the page's placeholder.
      env {
        name  = "STRIPE_PUBLISHABLE_KEY"
        value = var.web_donations.stripe_publishable_key
      }
      env {
        name  = "STRIPE_DONATE_ONE_OFF_BUTTON_ID"
        value = var.web_donations.one_off_button_id
      }
      env {
        name  = "STRIPE_DONATE_MONTHLY_BUTTON_ID"
        value = var.web_donations.monthly_button_id
      }
      env {
        name  = "STRIPE_DONOR_PORTAL_URL"
        value = var.web_donations.donor_portal_url
      }

      # Rate limits (Joel 2026-11-21): the website key, sent with web's calls to
      # api-public-read so they share one large allowance. Cloud Run reads it from Secret
      # Manager when a copy starts; the plan and state hold only its name and version.
      env {
        name = "WEBSITE_KEY"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.website_key.secret_id
            version = google_secret_manager_secret_version.website_key.version
          }
        }
      }

      # The page policy's Bunny addresses (HDR-3, apps/web/src/lib/content-security-policy.ts):
      # the two picture hosts and the images zone's upload host, as origins. Left out while
      # media signing or image uploads are off: the policy then names no host for them.
      dynamic "env" {
        for_each = local.web_bunny_env
        content {
          name  = env.key
          value = env.value
        }
      }

      # Logs (libs/logging): the names of the HMAC keys (secrets.tf), read through libs/secrets
      # like the APIs (GCP_PROJECT below says which project).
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
      env {
        name  = "GCP_PROJECT"
        value = var.project_id
      }

      # As for the APIs: ready = the port is open, looked at every second.
      # GET /health exists for manual checks.
      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 1
        failure_threshold = 30
      }
    }
  }

  # A new revision must be able to read the website key when it starts.
  depends_on = [
    google_secret_manager_secret_iam_member.website_key,
    google_secret_manager_secret_iam_member.log_hmac,
    google_secret_manager_secret_iam_member.axiom_ingest_token,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "web_invokers" {
  for_each = var.web_public ? toset([]) : toset(var.web_invokers)

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.web.name
  role     = "roles/run.invoker"
  member   = each.value
}
