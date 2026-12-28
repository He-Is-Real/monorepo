# Dev Bunny.net: a Stream library (video/audio), an S3-compatible storage zone
# in London and a pull zone (CDN) in front of it (images). Applied with
# tools/scripts/tf.sh, as tf-bunny by default (TF_SH_IDENTITY=self for your own
# credentials):
#
#   tools/scripts/tf.sh bunny init
#   tools/scripts/tf.sh bunny plan
#   tools/scripts/tf.sh bunny apply
#
# This root's state holds Bunny keys (the approved exception in AGENTS.md). CI
# plans it only on main (tofu-apply.yml, tofu-drift.yml), never in PRs, and
# never prints its raw output; nothing reads its state. State and saved plans
# are encrypted with the tofu-bunny key, which only developers and tf-bunny can
# use (modules/bootstrap/kms.tf).

terraform {
  required_version = ">= 1.11"
  required_providers {
    bunnynet = {
      source  = "BunnyWay/bunnynet"
      version = "~> 0.19"
    }
    google = {
      source  = "hashicorp/google"
      version = "~> 8.5"
    }
  }
}

provider "google" {
  project = "heisreal-dev"
  region  = "europe-west2"
}

# The account API key, read from Secret Manager with your own Google login for
# this run only: ephemeral, so it's never written to state or plan files.
# Created by the bootstrap root; the value is added by a developer (README, "Bunny.net").
ephemeral "google_secret_manager_secret_version" "bunny_account_api_key" {
  project = "heisreal-dev"
  secret  = "bunny-account-api-key"
}

provider "bunnynet" {
  api_key = ephemeral.google_secret_manager_secret_version.bunny_account_api_key.secret_data
}

# Never public: refuse to plan if allUsers or allAuthenticatedUsers holds
# any role on the state bucket, the project, the KMS keyring, either key or a
# `bunny-*` secret (modules/bunny-state-guard, tested offline). Who else has
# access is bootstrap's job; org-level grants: tools/scripts/check-bunny-fences.sh.
# tf-bunny reads these policies through roles/iam.securityReviewer.
data "google_storage_bucket_iam_policy" "tfstate" {
  bucket = "heisreal-dev-tfstate"
}

data "google_project_iam_policy" "project" {
  project = "heisreal-dev"
}

data "google_secret_manager_secrets" "all" {
  project = "heisreal-dev"
}

locals {
  bunny_secrets = [
    for s in data.google_secret_manager_secrets.all.secrets : s.secret_id if startswith(s.secret_id, "bunny-")
  ]
}

data "google_secret_manager_secret_iam_policy" "bunny" {
  for_each = toset(local.bunny_secrets)

  project   = "heisreal-dev"
  secret_id = each.value
}

data "google_kms_key_ring_iam_policy" "tofu" {
  key_ring_id = "projects/heisreal-dev/locations/europe-west2/keyRings/tofu"
}

data "google_kms_crypto_key_iam_policy" "key" {
  for_each = toset(["tofu-state", "tofu-bunny"])

  crypto_key_id = "projects/heisreal-dev/locations/europe-west2/keyRings/tofu/cryptoKeys/${each.value}"
}

module "never_public" {
  source = "../../../modules/bunny-state-guard"

  policies = merge(
    {
      bucket  = try(jsondecode(data.google_storage_bucket_iam_policy.tfstate.policy_data).bindings, [])
      project = try(jsondecode(data.google_project_iam_policy.project.policy_data).bindings, [])
      keyring = try(jsondecode(data.google_kms_key_ring_iam_policy.tofu.policy_data).bindings, [])
    },
    { for k, d in data.google_kms_crypto_key_iam_policy.key : "key/${k}" => try(jsondecode(d.policy_data).bindings, []) },
    { for k, d in data.google_secret_manager_secret_iam_policy.bunny : "secret/${k}" => try(jsondecode(d.policy_data).bindings, []) },
  )
}

moved {
  from = terraform_data.state_is_private
  to   = terraform_data.never_public
}

resource "terraform_data" "never_public" {
  lifecycle {
    precondition {
      condition     = length(module.never_public.public_grants) == 0
      error_message = "Public access found: ${join(", ", module.never_public.public_grants)}. Remove it through OpenTofu (bootstrap or this root) before planning Bunny."
    }
    # Fails closed if the listing is wrong (e.g. missing permission or a filter).
    precondition {
      condition     = contains(local.bunny_secrets, "bunny-account-api-key")
      error_message = "Couldn't list the bunny-* secrets; refusing to plan."
    }
  }
}

module "bunny" {
  source = "../../../modules/bunny"

  project_id  = "heisreal-dev"
  environment = "dev"
  region      = "europe-west2"

  # Signed, expiring links everywhere; api-public-read signs them for
  # published stories, api-user for the cards of a person's favourites
  # (hearts, M2), and api-admin one-hour links for moderators (M3 plan PR 1).
  # Their service accounts are made by the gcp root.
  token_auth = {
    stream_embed = true
    stream_cdn   = true
    images       = true
  }
  signing_key_readers = [
    "serviceAccount:api-public-read@heisreal-dev.iam.gserviceaccount.com",
    "serviceAccount:api-user@heisreal-dev.iam.gserviceaccount.com",
    "serviceAccount:api-admin@heisreal-dev.iam.gserviceaccount.com",
  ]
  # M2's uploads: api-user creates and signs them with the library key and
  # the images zone password (infra/terraform/README.md, "Uploads").
  upload_key_readers = ["serviceAccount:api-user@heisreal-dev.iam.gserviceaccount.com"]
  # The nightly housekeeping Job lists and deletes orphaned story videos with the library's
  # API key (modules/gcp/housekeeping.tf; the gcp root makes its service account).
  # An Admin's Delete (Joel 2026-11-14): api-admin deletes the story's videos with it
  # at once, and its picture folder with the zone's password (below).
  stream_key_readers = [
    "serviceAccount:housekeeping@heisreal-dev.iam.gserviceaccount.com",
    "serviceAccount:api-admin@heisreal-dev.iam.gserviceaccount.com",
  ]
  # ...and deletes the images-zone folders of stories that are gone (erasure's pictures and
  # abandoned drafts') with the zone's password. The dev-seed Job copies the dummy stories'
  # pictures into their folders with it on each reset (dev only).
  storage_password_readers = [
    "serviceAccount:dev-seed@heisreal-dev.iam.gserviceaccount.com",
    "serviceAccount:housekeeping@heisreal-dev.iam.gserviceaccount.com",
    "serviceAccount:api-admin@heisreal-dev.iam.gserviceaccount.com",
  ]

  # Media ready (M2 plan item 13): api-user checks Bunny's webhook signatures with the library's
  # read-only key, and Bunny posts each video's events to api-user. The media worker reads a
  # video's status, size, length, thumbnail and title with it (apps/media-worker). Its account is
  # made by the gcp root (already applied; on a fresh project apply gcp first).
  readonly_key_readers = [
    "serviceAccount:api-user@heisreal-dev.iam.gserviceaccount.com",
    "serviceAccount:media-worker@heisreal-dev.iam.gserviceaccount.com",
  ]
  stream_webhook_url = "https://api-user-jbxp6odnsa-nw.a.run.app/v1/webhooks/bunny"
  # Audio picture videos (Joel, 2026-11-07; 2026-11-08): the result writer makes them and
  # signs the worker's one-hour pass with the library key, picture links with the images token
  # key, and 2-minute links to one copy of an audio file's sound with the sound zone's token key.
  # The worker holds no key to Bunny's storage. The account is made by the gcp root (applied).
  result_writer_readers = ["serviceAccount:workflow@heisreal-dev.iam.gserviceaccount.com"]

  # Where the library's videos live (Bunny made it with library 789855).
  stream_storage_zone = { id = 2014507, name = "vz-bd66cea0-80b" }
  # ...and its pull zone, as a known value so a library change leaves the Stream token key's
  # secret alone (#106). The library checks it is its own.
  stream_pullzone_id = 6862352

  depends_on = [terraform_data.never_public]
}

import {
  to = module.bunny.bunnynet_storage_zone.stream[0]
  id = "2014507"
}

output "bunny" {
  value = module.bunny
}
