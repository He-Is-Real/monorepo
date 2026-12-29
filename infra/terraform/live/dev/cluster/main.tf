# Dev in-cluster configuration: External Secrets Operator, SurrealDB (from the
# gke-dev Kustomize overlay).
#
# Stop/start SurrealDB (disk is kept):
#   terraform apply -var surrealdb_replicas=0   # or =1
# Back up now:
#   terraform apply -var backup_run=<new id>
# Migrate the schema: every apply; a new Job runs when libs/database/schema or
# clerk.auto.tfvars changed. Migrate, then deploy.

terraform {
  required_version = ">= 1.11"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.5"
    }
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 3.3"
    }
    helm = {
      source  = "hashicorp/helm"
      version = "~> 3.3"
    }
    kustomization = {
      source  = "kbst/kustomization"
      version = "~> 0.9"
    }
  }
}

provider "google" {
  project = "heisreal-dev"
  region  = "europe-west2"
}

data "terraform_remote_state" "gcp" {
  backend = "gcs"
  config = {
    bucket = "heisreal-dev-tfstate"
    prefix = "dev/gcp"
  }
}

# Ephemeral: the caller's short-lived Google token is used for this run only
# and never written to state.
ephemeral "google_client_config" "current" {}

locals {
  gcp = data.terraform_remote_state.gcp.outputs.gcp

  # IAM-protected DNS endpoint with a publicly trusted certificate; the
  # caller's own Google token authenticates (no kubeconfig files, no keys).
  cluster_host = "https://${local.gcp.cluster_dns_endpoint}"
  token        = ephemeral.google_client_config.current.access_token
}

provider "kubernetes" {
  host  = local.cluster_host
  token = local.token
}

provider "helm" {
  kubernetes = {
    host  = local.cluster_host
    token = local.token
  }
}

provider "kustomization" {
  kubeconfig_raw = yamlencode({
    apiVersion      = "v1"
    kind            = "Config"
    current-context = "gke"
    clusters        = [{ name = "gke", cluster = { server = local.cluster_host } }]
    users           = [{ name = "gke", user = { token = local.token } }]
    contexts        = [{ name = "gke", context = { cluster = "gke", user = "gke" } }]
  })
}

variable "surrealdb_replicas" {
  description = "1 = running, 0 = stopped (disk kept)."
  type        = number
  default     = 1
}

variable "clerk_jwt_public_key" {
  description = "Clerk's PEM public key (set in clerk.auto.tfvars). Empty: no person sessions."
  type        = string
  default     = ""
}

variable "backup_run" {
  description = "Set to a new id to run a SurrealDB backup now (e.g. -var backup_run=20261005a)."
  type        = string
  default     = ""
}

module "cluster" {
  source = "../../../modules/cluster"

  surrealdb_overlay_path = "${path.root}/../../../../k8s/surrealdb/overlays/gke-dev"
  surrealdb_replicas     = var.surrealdb_replicas
  backup_run             = var.backup_run

  # Schema migration: applied by the migrate Job on every content change.
  schema_dir           = "${path.root}/../../../../../libs/database/schema"
  clerk_jwt_public_key = var.clerk_jwt_public_key
  # The dev-seed Job's own system user (password from the gcp root's dev_seed). Dev only:
  # modules/cluster and modules/db-identity refuse it anywhere else. The Job loads the
  # dataset.
  dev_seed_login = true
  # Wipe dev's database once and rebuild it from the schema and data scripts, then dev-seed
  # (database review 2, Joel 2026-11-05: dev holds test data only). The migration runner does it
  # once per name; a later wipe needs a new name. Dev only (refused anywhere else).
  # db-review-2-b1: one story table and its status log replace publicStory and
  # moderationReview (database review 2, part B1); no migration script, so dev is wiped again.
  # db-review-2-b2: storyFile replaces uploadGrant and hiddenStory, and the story points at its
  # files (database review 2, part B2); wiped again, no migration.
  # m3-story-states: five story states and an action on each status log entry, Edit instead of
  # Withdraw, and the version 0 legal texts edited in place (M3, Joel 2026-11-11); wiped again.
  # m3-block-list: version 0 of the legal texts edited in place for the block list and AI tools
  # (Joel 2026-11-11, dev only, no real users); data/0009 changed, so wiped again.
  # share-flow-tidy: a story's picture has no description any more (image.alt removed, Joel
  # 2026-11-14); wiped again, no migration.
  # picture-at-submit: a video's picture is set at Bunny when the story is sent, and the picture
  # lock field is gone (Joel 2026-11-17); wiped again, no migration.
  # sender-staff-emails: version 0 of the privacy notice edited in place for the email each story
  # is sent with, and the status log keeps the sender's and staff members' emails
  # (Joel 2026-11-17); data/0009 changed, so wiped again, no migration.
  # privacy-originals: version 0 of the privacy notice edited in place: Bunny keeps each video's
  # original upload (Joel 2026-11-19); data/0009 changed, so wiped again, no migration.
  # block-list-notes: block-list entries gain an optional note, which api-admin may change, and
  # version 0 of the privacy notice says we keep it (Joel 2026-11-22);
  # data/0009 changed, so wiped again, no migration.
  # no-imports: every person has a Clerk id from creation until erasure, and the legacy-person
  # link is gone (Joel 2026-11-29, NA-2: imports deferred); wiped again, no migration.
  # trim-story-text: a written story's edge spaces and invisible characters are trimmed when it is
  # sent (Joel 2026-11-29, ZW-1); functions and events changed, wiped again, no migration.
  # browser-recording-privacy: version 0 of the privacy notice edited in place: a recording made
  # in the browser stays on the device until used (BR12, BR17 Joel 2026-12-10: "update the privacy
  # notice in the default dev db data"); data/0009 changed, so wiped again, no migration.
  # stored-transcript: story files gain a checked transcript (a list of { startMs, text }) and
  # media jobs a `transcribe` kind; search covers transcript words (Joel 2026-12-12, TC1, TC7,
  # TC8); schema changed, wiped again, no migration.
  # upload-log: deleting a story deletes its file records whole, and the upload limits count from
  # the new uploadLog (Joel 2026-12-16, TC19); schema changed, wiped again, no migration.
  # privacy-uploads-transcription: version 0 of the privacy notice edited in place for upload
  # records and transcription (Joel 2026-12-16, TC20); data/0009 changed, so wiped again, no
  # migration.
  # one-story-text: a story has one text, its body, and the description field is gone (Joel
  # 2026-12-28, BWF1); schema changed, wiped again, no migration.
  # terms-contact-email: version 0 of the terms of use and the privacy notice edited in place for the contact email (Joel
  # 2026-12-28); data/0009 changed, so wiped again, no migration.
  dev_database_reset = "terms-contact-email"
  # The automatic cluster plan's identity (modules/bootstrap), dry-run RBAC in `database`.
  cluster_planner_email = "tf-cluster-planner@heisreal-dev.iam.gserviceaccount.com"

  # Rotating service passwords (gcp root) restarts SurrealDB with the new ones (identity.tf).
  identity_rotation = try(tostring(local.gcp.surreal_secret_rotation), "1")

  surrealdb_expected_settings = {
    GCP_PROJECT          = "heisreal-dev"
    GKE_CLUSTER_NAME     = local.gcp.cluster_name
    GKE_CLUSTER_LOCATION = local.gcp.cluster_location
    BACKUP_BUCKET        = local.gcp.backups_bucket
    SECRETS_GSA          = local.gcp.surrealdb_secrets_gsa
    BACKUP_GSA           = local.gcp.surrealdb_backup_gsa
    RUN_SUBNET_CIDR      = local.gcp.run_subnet_cidr
  }

  eso_image_repository = "${local.gcp.registry.ghcr}/external-secrets/external-secrets"
}

output "migrate_job" {
  value = module.cluster.migrate_job
}

output "identity_config" {
  value = module.cluster.identity_config
}
