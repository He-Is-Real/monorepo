# Axiom, where every log entry also goes (libs/logging/src/axiom.ts): Joel's
# free (Personal) organisation "He Is Real" (id he-is-real-uuwg), default edge deployment EU
# Central 1 (AWS). Applied like stripe, as tf-deployer:
#
#   tools/scripts/tf.sh axiom init
#   tools/scripts/tf.sh axiom plan
#   tools/scripts/tf.sh axiom apply
#
# Never planned on pull requests (tf-planner can't read the token); tofu-apply.yml plans it on
# main in wave 1, with gcp, bunny and stripe, and tofu-drift.yml checks it
# weekly. The state holds the dataset's settings and the dashboards, never a token.
#
# API tokens are never managed here: an `axiom_token` resource would put the token's value in
# state. They are made by hand in Axiom (docs/tooling-and-accounts.md, "Axiom").

terraform {
  required_version = ">= 1.11"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.5"
    }
    axiom = {
      source  = "axiomhq/axiom"
      version = "~> 1.10.0"
    }
  }
}

provider "google" {
  project = "heisreal-dev"
  region  = "europe-west2"
}

# Advanced token `heisreal-terraform` (Axiom's "Terraform" preset), read from Secret Manager for
# this run only: ephemeral, so it's never written to state or plan files. The secret is created by
# the bootstrap root, which lets tf-deployer read it; Joel adds the value (infra/terraform/README.md,
# "Axiom (logs)").
ephemeral "google_secret_manager_secret_version" "axiom_terraform_token" {
  project = "heisreal-dev"
  secret  = "axiom-terraform-token"
}

# The management API is api.axiom.co for every organisation, whatever its edge deployment: only
# ingest and queries go to the edge (Axiom docs, "Edge deployments"). An advanced token belongs to
# one organisation, so the provider needs no organisation id.
provider "axiom" {
  api_token = trimspace(ephemeral.google_secret_manager_secret_version.axiom_terraform_token.secret_data)
  base_url  = "https://api.axiom.co"
}

locals {
  # The organisation's default edge deployment (Settings → General): EU Central 1 (AWS). The free
  # plan has no UK edge (README, "Where data lives"). A dataset's edge can't change after creation.
  edge_deployment = "cloud.eu-central-1.aws"
}

# One dataset per environment (later heisreal-prod, in its own root). Made by hand on 2026-11-25
# and adopted here; settings exactly as made: events, 30 days.
import {
  to = axiom_dataset.logs
  id = "heisreal-dev"
}

resource "axiom_dataset" "logs" {
  name                 = "heisreal-dev"
  kind                 = "axiom:events:v1"
  edge_deployment      = local.edge_deployment
  use_retention_period = true
  retention_days       = 30 # Every event kept for 30 days, no sampling
}

# OpenTelemetry spans (Joel 2026-11-25): Axiom keeps each OpenTelemetry signal in its own
# dataset. One traces dataset is shared by dev and production (each span carries
# `deployment.environment.name`), so the free plan's 3 datasets are logs-dev, logs-prod and this one.
# Managed here; a prod root only sends to it.
resource "axiom_dataset" "traces" {
  name                 = "heisreal-traces"
  description          = "OpenTelemetry spans from every environment (LG-15)"
  kind                 = "axiom:events:v1"
  edge_deployment      = local.edge_deployment
  use_retention_period = true
  retention_days       = 30
}

# Dashboards (dashboard-*.tf), one file each, built with the building-dashboards skill
# (.agents/skills/building-dashboards): each answers one question, and its two scripts check the
# files and run every query. Never by story or address (LG-8): pages are counted by kind. One
# table names accounts (id and role, LG-14d): site use's most active accounts. One table
# lists trace ids (a random id, not a person): Service health's slowest requests. Monitors and
# notifiers come later, once Joel has chosen what to watch and who gets told (the free plan allows
# 3 monitors, and each one runs a query on a schedule).
locals {
  # The dataset every chart reads; a prod root reuses the dashboard files with its own.
  dataset = axiom_dataset.logs.name
  ds      = "['${axiom_dataset.logs.name}']"
  # The traces dataset is shared by every environment; charts over it keep to this one.
  traces_ds  = "['${axiom_dataset.traces.name}']"
  traces_env = "dev"

  # The condition every headline number uses for "people" (measured on dev, 30 Nov 2026): not the
  # uptime checks (`rate_limit.group` health), not the website's own server calls to the APIs
  # (user agent `node`: counted once, as the page view that caused them), and not our own tests.
  # Tests reach dev as headless Chrome (`client.device` bot), as Playwright's API client
  # (`Playwright/…`, marked desktop) and, in one behavioural test that must look like a real
  # browser (apps/dev-seed/behavioural/clerk.behaviour.ts), as Chrome 141 on Linux.
  people = join(" and ", [
    "['rate_limit.group'] != 'health'",
    "tostring(['client.user_agent']) != 'node'",
    "tostring(['client.device']) != 'bot'",
    "not(tostring(['client.user_agent']) has_any ('Playwright', 'HeadlessChrome', 'Chrome/141.0.0.0'))",
  ])
  # The website's page spans (server side, one per page or client navigation), named by route
  # pattern ("GET /stories/[slug]"), never by the page's own address.
  page_spans = join(" and ", [
    "['resource.deployment.environment.name'] == '${local.traces_env}'",
    "['service.name'] == 'web'",
    "kind == 'server'",
    "name matches regex '^(RSC )?GET /'",
  ])

  # Shared dashboard settings: shared with the organisation, no auto-refresh (a dashboard only
  # queries while it's open, and each refresh costs query time from the free 10 GB-hours a
  # month), last 24 hours by default.
  dashboard_defaults = {
    owner           = "X-AXIOM-EVERYONE"
    schemaVersion   = 2
    refreshTime     = 0
    timeWindowStart = "qr-now-24h"
    timeWindowEnd   = "qr-now"
  }
}
