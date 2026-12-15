# Cloudflare for the worker shell (CWA-22: "cloudflare tunnels for access instead of doing any
# church network configuration"; CWA-6 D: no domain, the Cloudflare One Client). All inside
# Cloudflare's free Zero Trust plan (up to 50 users), £0. How it fits together:
# docs/runbooks/worker-os.md, "Shell"; how to run this root: infra/terraform/README.md,
# "Cloudflare".
#
# Per worker machine with an address in its OpenTofu line (gcp root, worker_identity.machines):
#   - a tunnel the machine opens outwards (cloudflared, infra/worker-os), and a private network
#     route sending that machine's made-up address (10.213.0.0/16) down it;
#   - a Secret Manager secret `worker-tunnel-<machine>` holding the tunnel's token, readable by
#     the workers' shared identity (media-worker; CWA-8p), which the machine fetches and keeps
#     on its own disk (CWA-8a).
# Once for the account: who may enrol a Cloudflare One Client (the developers below, by a
# one-time PIN to their email), the client sending only 10.213.0.0/16 through Cloudflare, and
# Cloudflare's TCP proxy, which carries the client's traffic to the tunnels.
#
# The tunnel token never enters state: Cloudflare makes the tunnel's secret, and the token is
# read from Cloudflare's API and written straight into Secret Manager by
# tools/scripts/worker-tunnel-token.sh, run once per tunnel by the terraform_data below. Applied
# by tofu-apply.yml after merge (wave 2, after gcp), as tf-deployer; a developer, locally:
#
#   tools/scripts/tf.sh cloudflare init
#   tools/scripts/tf.sh cloudflare plan -out=/tmp/cloudflare.tfplan
#   tools/scripts/tf.sh cloudflare apply /tmp/cloudflare.tfplan

terraform {
  required_version = ">= 1.11"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.5"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }
}

provider "google" {
  project = "heisreal-dev"
  region  = "europe-west2"
}

# An account API token, read from Secret Manager for this run only: ephemeral, so it's never
# written to state or plan files. The secret is created by the bootstrap root, which lets
# tf-deployer read it; Joel adds the value (README, "Cloudflare").
ephemeral "google_secret_manager_secret_version" "cloudflare_api_token" {
  project = "heisreal-dev"
  secret  = "cloudflare-api-token"
}

provider "cloudflare" {
  api_token = trimspace(ephemeral.google_secret_manager_secret_version.cloudflare_api_token.secret_data)
}

data "terraform_remote_state" "gcp" {
  backend = "gcs"
  config = {
    bucket = "heisreal-dev-tfstate"
    prefix = "dev/gcp"
  }
}

locals {
  project = "heisreal-dev"
  # The He Is Real Cloudflare account (not a secret: it names the account, it opens nothing).
  account_id = "bb383095f49cff24dfb72b166e58aa7c"
  gcp        = data.terraform_remote_state.gcp.outputs.gcp

  # Who may enrol a Cloudflare One Client: the same people the gcp root lets ask shell-signer
  # for a certificate (shell_signer.callers there).
  shell_users = ["joel@heisreal.today"]
}

# The tunnels, their tokens and the client settings: modules/cloudflare. Every machine's private
# address is in 10.213.0.0/16, which the Cloudflare One Client sends through Cloudflare and each
# machine hands to its sshd (infra/worker-os, shell.nft).
module "cloudflare" {
  source = "../../../modules/cloudflare"

  environment        = "dev"
  project            = local.project
  account_id         = local.account_id
  api_token          = trimspace(ephemeral.google_secret_manager_secret_version.cloudflare_api_token.secret_data)
  token_script       = abspath("${path.module}/../../../../../tools/scripts/worker-tunnel-token.sh")
  machines           = local.gcp.worker_machines
  shell_users        = local.shell_users
  media_worker_email = local.gcp.media_worker_email
}

output "tunnels" {
  description = "Each machine's tunnel id and private address (no token)."
  value       = module.cloudflare.tunnels
}
