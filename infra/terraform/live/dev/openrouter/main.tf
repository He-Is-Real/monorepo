# OpenRouter, the route to TypeSafe's Jev for the AI check (Joel 2027-01-01): dev's workspace, its
# spending cap, which models it may use, and the AI check's own API key. Applied like axiom, as
# tf-deployer:
#
#   tools/scripts/tf.sh openrouter init
#   tools/scripts/tf.sh openrouter plan
#   tools/scripts/tf.sh openrouter apply
#
# The state and saved plans hold the AI check's API key: one of the two approved exceptions to "state
# never holds secrets" (infra/terraform/AGENTS.md). They are encrypted, and only developers and
# tf-deployer (CI on main) can read them: modules/bootstrap/state.tf closes dev/openrouter/ to the
# planners, which run pull requests' code. Never planned on pull requests; tofu-apply.yml plans it on
# main in wave 1 and tofu-drift.yml checks it weekly.

terraform {
  required_version = ">= 1.11"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.5"
    }
    # Exact: generated from OpenRouter's API, several 0.x releases a week.
    openrouter = {
      source  = "OpenRouterTeam/openrouter"
      version = "0.3.519"
    }
  }
}

provider "google" {
  project = "heisreal-dev"
  region  = "europe-west2"
}

# The organisation's management key `heisreal-terraform`, read from Secret Manager for this run only:
# ephemeral, so it's never written to state or plan files. The secret is created by the bootstrap
# root, which lets tf-deployer read it; Joel adds the value (infra/terraform/README.md, "OpenRouter").
ephemeral "google_secret_manager_secret_version" "openrouter_management_key" {
  project = "heisreal-dev"
  secret  = "openrouter-management-key"
}

provider "openrouter" {
  api_key = trimspace(ephemeral.google_secret_manager_secret_version.openrouter_management_key.secret_data)
}

locals {
  # The owner's cap for the AI check on dev is £2 a month. At £0.7868 to the dollar (30 December 2026) $2.50 is £1.97.
  monthly_limit_usd = 2.5

  # What a key may call, the same in every workspace.
  jev_only = {
    # The dated release, which is also how OpenRouter stores "typesafe/jev-1.16": a later 1.16 build
    # isn't allowed until this line changes.
    allowed_models    = ["typesafe/jev-1.16-20261216"]
    allowed_providers = ["typesafe"]

    enforce_zdr_anthropic = true
    enforce_zdr_google    = true
    enforce_zdr_openai    = true
    enforce_zdr_xai       = true
    enforce_zdr_other     = true # TypeSafe

    allow_safety_retention_google = false
    allow_safety_retention_openai = false
    allow_safety_retention_other  = false

    enable_free_model_publication = false
    enable_free_model_training    = false
    enable_paid_model_training    = false
  }
}

resource "openrouter_workspace" "dev" {
  name        = "dev"
  slug        = "dev"
  description = "The AI check on dev"

  # Nobody but the provider sees a story: no copies to other tools. Prompt logging is off by default
  # and can only be turned on in OpenRouter's dashboard, which the next plan would show.
  is_observability_broadcast_enabled  = false
  is_observability_io_logging_enabled = false
  is_data_discount_logging_enabled    = false
}

# The cap on everything in the workspace, whichever key spends it.
resource "openrouter_workspace_budget" "monthly" {
  workspace_ref = openrouter_workspace.dev.id
  interval      = "monthly"
  limit_usd     = local.monthly_limit_usd
}

# The workspace's default, so it applies to every key in it: only Jev 1.16, only from TypeSafe, and
# only through a zero data retention endpoint (OpenRouter may still keep content its screening for child
# sexual abuse material flags; README, "OpenRouter"). With no such endpoint free, the request fails; it never
# falls back to one that keeps data.
resource "openrouter_guardrail_policy_model_availability" "jev_only" {
  name                 = "Jev 1.16 with zero data retention"
  policy_type          = "model_availability"
  workspace_id         = openrouter_workspace.dev.id
  is_workspace_default = true

  config = local.jev_only
}

# OpenRouter's built-in workspace, which every organisation starts with. Nothing of ours uses it, and it
# holds no key. It is managed here so that a key made in it by hand gets dev's limits on logging and on
# what it may call: no logging, and only Jev 1.16 through a zero data retention endpoint. Dev's
# spending cap is dev's alone.
import {
  to = openrouter_workspace.default
  id = "2b4bb9e6-cbc4-5fef-b733-2372bc63e372"
}

resource "openrouter_workspace" "default" {
  name = "Default Workspace"
  slug = "default"

  is_observability_broadcast_enabled  = false
  is_observability_io_logging_enabled = false
  is_data_discount_logging_enabled    = false
}

resource "openrouter_guardrail_policy_model_availability" "default_jev_only" {
  name                 = "Jev 1.16 with zero data retention"
  policy_type          = "model_availability"
  workspace_id         = openrouter_workspace.default.id
  is_workspace_default = true

  config = local.jev_only
}

# The key the AI check calls Jev with. Made only once the policy and the budget are in place.
resource "openrouter_api_key" "ai_check" {
  name         = "ai-check-dev"
  workspace_id = openrouter_workspace.dev.id
  limit        = local.monthly_limit_usd
  limit_reset  = "monthly"

  depends_on = [
    openrouter_guardrail_policy_model_availability.jev_only,
    openrouter_workspace_budget.monthly,
  ]
}

# Its copy for the service. Nobody reads it yet: the AI check's own change (ticket 382) gives the
# workflow service access.
resource "google_secret_manager_secret" "ai_check_key" {
  project   = "heisreal-dev"
  secret_id = "openrouter-ai-check-key"
  labels = {
    app         = "heisreal"
    environment = "dev"
    managed-by  = "terraform"
    component   = "openrouter"
  }

  replication {
    user_managed {
      replicas {
        location = "europe-west2" # GDPR: stays in the UK
      }
    }
  }
}

resource "google_secret_manager_secret_version" "ai_check_key" {
  secret         = google_secret_manager_secret.ai_check_key.id
  secret_data_wo = openrouter_api_key.ai_check.key
  # OpenRouter's public id for the key, so a new key makes a new version.
  secret_data_wo_version = parseint(substr(openrouter_api_key.ai_check.hash, 0, 12), 16)

  lifecycle {
    create_before_destroy = true
  }
}
