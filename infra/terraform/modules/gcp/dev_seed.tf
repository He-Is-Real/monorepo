# Dev-seed, a Cloud Run Job that resets the dev database to the dummy dataset, or to the private one
# in the bucket below (apps/dev-seed). Dev only (var.dev_seed refuses any other project). It reaches SurrealDB like
# the APIs (Direct VPC egress, the cluster's VPC-scope DNS name) and signs in as `dev_seed`, a
# dev-only system user the cluster root's dev_seed_login creates with this password. The media it
# points at were uploaded once (apps/dev-seed, upload-media); each reset copies the dummy stories'
# pictures into the stories' folders in the images zone (pictures.ts), with the zone's password
# (the bunny root's storage_password_readers grant; apply that root first).
#
# Ci-dev-seeder ("Reset dev data", "Dev behavioural tests") may start this one Job and
# watch its executions, nothing else: no other Job or service, no secrets, no logs, no reading of the
# private bucket. It may start the Job with overrides (jobsExecutorWithOverrides), for one use: the
# dataset chosen in "Reset dev data" (DEV_SEED_DATASET). Google can't limit an override to one
# setting; only those two workflows on main can sign in as it (bootstrap's dev_seed_gate). Starting a Job isn't a change to the
# infrastructure, so it needs no OpenTofu apply.

resource "google_service_account" "dev_seed" {
  count = var.dev_seed ? 1 : 0

  project      = var.project_id
  account_id   = "dev-seed"
  display_name = "Cloud Run Job: dev-seed (dummy data, dev only)"
}

resource "google_secret_manager_secret_iam_member" "dev_seed" {
  count = var.dev_seed ? 1 : 0

  project   = var.project_id
  secret_id = google_secret_manager_secret.surreal["surreal-dev-seed-password"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.dev_seed[0].member
}

# --- The private dataset -----------------------------------------------------------------------
# dataset.json and bunny-media.json: realistic made-up stories that never enter this public
# repository (apps/dev-seed/README.md, "The private dataset"). Their source is the private project
# repository, so an overwritten or lost copy is uploaded again and no versions are kept.
resource "google_storage_bucket" "dev_seed_private" {
  count = var.dev_seed ? 1 : 0

  project                     = var.project_id
  name                        = "${var.project_id}-seed-private"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = merge(local.labels, { component = "dev-seed" })

  versioning {
    enabled = false
  }
}

# Authoritative: replaces the default "project viewers can read objects" bindings, which would let
# tf-planner, so any workflow in this public repository, read the stories. Only the Job reads them.
# Developers write them through their project-level storage.admin (bootstrap).
data "google_iam_policy" "dev_seed_private" {
  count = var.dev_seed ? 1 : 0

  binding {
    role    = "roles/storage.objectViewer"
    members = [google_service_account.dev_seed[0].member]
  }
}

resource "google_storage_bucket_iam_policy" "dev_seed_private" {
  count = var.dev_seed ? 1 : 0

  bucket      = google_storage_bucket.dev_seed_private[0].name
  policy_data = data.google_iam_policy.dev_seed_private[0].policy_data
}

resource "google_cloud_run_v2_job" "dev_seed" {
  count = var.dev_seed ? 1 : 0

  project             = var.project_id
  name                = "dev-seed"
  location            = var.region
  deletion_protection = false # dummy data only; nothing to protect
  labels              = local.labels

  template {
    task_count  = 1
    parallelism = 1

    template {
      service_account = google_service_account.dev_seed[0].email
      max_retries     = 0 # a reset is one transaction; a failure needs a look, not a retry
      timeout         = "600s"

      vpc_access {
        network_interfaces {
          network    = google_compute_network.this.id
          subnetwork = google_compute_subnetwork.run.id
        }
        egress = "PRIVATE_RANGES_ONLY"
      }

      containers {
        # Until Release Images has built dev-seed and images.auto.tfvars selects it: Google's
        # sample job, which prints a line and exits.
        image = lookup(var.images, "dev-seed", "us-docker.pkg.dev/cloudrun/container/job:latest")

        resources {
          limits = {
            cpu    = "1"
            memory = "512Mi"
          }
        }

        env {
          name  = "DEV_SEED_ENVIRONMENT"
          value = var.environment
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
        # A database-level system user (EDITOR), not a service record: the seed writes every
        # content table, and the schema's events still check every row (apps/dev-seed seed.ts).
        env {
          name  = "SURREAL_USER"
          value = "dev_seed"
        }
        env {
          name  = "SURREAL_PASSWORD_SECRET"
          value = "surreal-dev-seed-password"
        }
        env {
          name  = "CLERK_SECRET_KEY_SECRET"
          value = google_secret_manager_secret.clerk_secret_key.secret_id
        }
        # The stories a reset loads unless an execution says `private` ("Reset dev data").
        env {
          name  = "DEV_SEED_DATASET"
          value = "repo"
        }
        env {
          name  = "DEV_SEED_PRIVATE_BUCKET"
          value = google_storage_bucket.dev_seed_private[0].name
        }
        # The images zone the dummy stories' pictures go to: names only, never the password.
        dynamic "env" {
          for_each = var.api_user_image_uploads == null ? {} : {
            BUNNY_STORAGE_ZONE            = var.api_user_image_uploads.storage_zone
            BUNNY_STORAGE_S3_HOST         = var.api_user_image_uploads.s3_host
            BUNNY_STORAGE_S3_REGION       = var.api_user_image_uploads.s3_region
            BUNNY_STORAGE_PASSWORD_SECRET = var.api_user_image_uploads.password_secret
          }
          content {
            name  = env.key
            value = env.value
          }
        }
      }
    }
  }

  depends_on = [
    google_secret_manager_secret_iam_member.dev_seed,
    google_secret_manager_secret_iam_member.dev_seed_clerk_key,
    google_secret_manager_secret_iam_member.test_staff,
    google_secret_manager_secret_version.test_staff,
    google_storage_bucket_iam_policy.dev_seed_private,
  ]
}

resource "google_cloud_run_v2_job_iam_member" "ci_dev_seeder" {
  for_each = var.dev_seed && var.ci_dev_seeder_email != "" ? toset([
    "roles/run.jobsExecutorWithOverrides", # run.jobs.run, run.jobs.runWithOverrides, run.executions.cancel
    "roles/run.viewer",                    # read the Job and its executions (`--wait`), on this Job only
  ]) : toset([])

  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_job.dev_seed[0].name
  role     = each.value
  member   = "serviceAccount:${var.ci_dev_seeder_email}"
}
