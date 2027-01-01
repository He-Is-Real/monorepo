# Keyless GitHub Actions access (Workload Identity Federation). GitHub issues a
# short-lived OIDC token per job; Google exchanges it for a short-lived token of
# one of these service accounts, depending on *what* the job is:
#
#   tf-planner          any workflow in this repo              read-only; automatic gcp plans
#   tf-cluster-planner  environment cluster-plan (reviewer      dry runs only, in the database
#                       approval), tofu-plan.yml on PRs        namespace; automatic cluster plans
#   ci-image-pusher     images.yml on a push to main          push to apps
#   ci-snapshot-pusher  manual snapshot-images.yml, any branch push to apps-scratch only
#   tf-deployer         tofu-apply.yml / tofu-drift.yml on     gcp, images and cluster applies
#                       main (outside dev, tofu-apply.yml
#                       only in the `production` environment)
#   tf-bunny            tofu-apply.yml / tofu-drift.yml on     the bunny root only (tf_bunny.tf)
#                       main (same rule outside dev)
#   ci-dev-seeder       reset-dev-data.yml / dev-behavioural-  start the dev-seed Job (the
#                       tests.yml dispatched on main           gcp root grants it on that Job only)
#   ci-dev-tester       dev-behavioural-tests.yml dispatched   read the two staff test accounts'
#                       on main                                addresses (the gcp root grants it)
#   ci-posture-scan     cloud-posture.yml on main, weekly or   read settings, not contents; add
#                       by hand                                results to its bucket (posture.tf)
#
# The gates are computed from the token's claims, so a workflow on another
# branch, another workflow file, or an automatic trigger cannot obtain the
# powerful roles.

resource "google_iam_workload_identity_pool" "github" {
  project                   = google_project.this.project_id
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.this]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  project                            = google_project.this.project_id
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-actions"
  display_name                       = "GitHub Actions OIDC"

  # Only tokens from this exact repository are accepted at all.
  attribute_condition = "assertion.repository_id == '${var.github_repository_id}'"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
    # workflow_ref is the top-level workflow file (callers of _images.yml).
    "attribute.push_gate" = join("", [
      "(assertion.ref == 'refs/heads/main' && assertion.event_name == 'push'",
      " && assertion.workflow_ref == '${var.github_repository}/.github/workflows/images.yml@refs/heads/main')",
      " ? 'allowed' : 'denied'",
    ])
    "attribute.snapshot_gate" = join("", [
      "(assertion.event_name == 'workflow_dispatch'",
      " && assertion.workflow_ref.startsWith('${var.github_repository}/.github/workflows/snapshot-images.yml@'))",
      " ? 'allowed' : 'denied'",
    ])
    # The automatic cluster plan. The boundary here is the `cluster-plan` environment (a
    # required reviewer in GitHub: no run gets this claim without approval) and the repository.
    # The workflow file and event are checked too, but on a pull request the workflow comes from
    # the PR branch, so they are no boundary; the Kubernetes admission policy is (the identity
    # can only send dry runs: modules/cluster/planner_dry_run_policy.yaml.tftpl). Forks get no
    # OIDC token. has(): other workflows' tokens have no environment claim.
    # In cluster_plan_gate.cel.tftpl (one source: tests/cluster-plan-gate.test.mjs evaluates it
    # with claim fixtures). workflow_ref, not job_workflow_ref: the latter is documented for
    # reusable workflows (it has been present for plain jobs too: deploy_gate below uses it).
    "attribute.cluster_plan_gate" = trimspace(templatefile("${path.module}/cluster_plan_gate.cel.tftpl", {
      repository = var.github_repository
    }))
    # tf-deployer and tf-bunny: main only, in the apply and drift workflows. job_workflow_ref is what
    # the deploy gate has always checked; for a plain job it equals workflow_ref, the fallback if a
    # workflow_run token ever lacks it. Tests: tests/{deploy,bunny}-gate.test.mjs.
    "attribute.deploy_gate" = local.apply_gates.deploy_gate
    "attribute.bunny_gate"  = local.apply_gates.bunny_gate
    # Ci-dev-seeder. Only "Reset dev data" and "Dev behavioural tests" dispatched on main,
    # so branch code never gets it. Not as a reusable workflow called from elsewhere.
    # Tests: tests/dev-seed-gate.test.mjs.
    "attribute.dev_seed_gate" = trimspace(templatefile("${path.module}/dev_seed_gate.cel.tftpl", {
      repository = var.github_repository
    }))
    # Ci-dev-tester: the same, for "Dev behavioural tests" alone. Tests: tests/dev-test-gate.test.mjs.
    "attribute.dev_test_gate" = trimspace(templatefile("${path.module}/dev_test_gate.cel.tftpl", {
      repository = var.github_repository
    }))
    # Ci-posture-scan: the weekly Prowler check, scheduled or run by hand on main (posture.tf).
    # Tests: tests/posture-gate.test.mjs.
    "attribute.posture_gate" = trimspace(templatefile("${path.module}/posture_gate.cel.tftpl", {
      repository = var.github_repository
    }))
  }

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

locals {
  # Joel, 2026-11-27: dev applies run on their own; an apply to production needs one
  # manual approval. Outside dev, tofu-apply.yml gets tf-deployer and tf-bunny only in a job that
  # runs in the `production` GitHub environment, which must have a required reviewer
  # (production_approval.cel.tftpl; tests/production-approval.test.mjs). Drift still plans
  # unattended. In dev the gates are unchanged.
  apply_gates = {
    for name in ["deploy_gate", "bunny_gate"] : name => (
      var.environment == "dev"
      ? trimspace(templatefile("${path.module}/${name}.cel.tftpl", { repository = var.github_repository }))
      : trimspace(templatefile("${path.module}/production_approval.cel.tftpl", {
        repository = var.github_repository
        gate       = trimspace(templatefile("${path.module}/${name}.cel.tftpl", { repository = var.github_repository }))
      }))
    )
  }
  pool = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}"
}

# --- planner: read-only, used by automatic plans ---------------------------
resource "google_service_account" "tf_planner" {
  project      = google_project.this.project_id
  account_id   = "tf-planner"
  display_name = "Terraform planner (CI, read-only)"
}

resource "google_project_iam_member" "tf_planner" {
  for_each = toset([
    "roles/viewer",
    "roles/iam.securityReviewer", # read IAM policies for the diff
  ])
  project = google_project.this.project_id
  role    = each.value
  member  = google_service_account.tf_planner.member
}

resource "google_service_account_iam_member" "tf_planner_wif" {
  service_account_id = google_service_account.tf_planner.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.repository/${var.github_repository}"
}

# --- cluster planner: automatic cluster plans ------------------------
# Separate from tf-planner. In Kubernetes it has only what
# modules/cluster/planner_dry_run_policy.yaml.tftpl gives it: get/create/patch
# on the overlay's kinds in `database` (no Secrets), with an admission policy
# that rejects anything but dry runs. Its Google IAM is just enough to reach
# the cluster: no Kubernetes IAM role (container.viewer would add reads
# elsewhere), no Secret Manager, read-only state. Only the cluster_plan_gate
# above can impersonate it.
resource "google_service_account" "tf_cluster_planner" {
  project      = google_project.this.project_id
  account_id   = "tf-cluster-planner"
  display_name = "Terraform cluster planner (CI, cluster-plan environment)"
}

resource "google_project_iam_custom_role" "cluster_connect" {
  project     = google_project.this.project_id
  role_id     = "gkeClusterConnect"
  title       = "GKE: reach the cluster's API (DNS endpoint), nothing inside"
  permissions = ["container.clusters.get", "container.clusters.connect"]
}

resource "google_project_iam_member" "tf_cluster_planner" {
  project = google_project.this.project_id
  role    = google_project_iam_custom_role.cluster_connect.name
  member  = google_service_account.tf_cluster_planner.member
}

resource "google_service_account_iam_member" "tf_cluster_planner_wif" {
  service_account_id = google_service_account.tf_cluster_planner.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.cluster_plan_gate/allowed"
}

# --- image pusher: push to main only ---------------------------------------
# Granted writer on the apps repository by the gcp root (which owns the repo).
resource "google_service_account" "ci_image_pusher" {
  project      = google_project.this.project_id
  account_id   = "ci-image-pusher"
  display_name = "CI image pusher (main branch pushes)"
}

resource "google_service_account_iam_member" "ci_image_pusher_wif" {
  service_account_id = google_service_account.ci_image_pusher.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.push_gate/allowed"
}

# --- snapshot pusher: development images from any branch -------------------
# Branch code is untrusted, so this identity can only write apps-scratch
# (granted by the gcp root), which prod never accepts.
resource "google_service_account" "ci_snapshot_pusher" {
  project      = google_project.this.project_id
  account_id   = "ci-snapshot-pusher"
  display_name = "CI snapshot pusher (any branch, apps-scratch only)"
}

resource "google_service_account_iam_member" "ci_snapshot_pusher_wif" {
  service_account_id = google_service_account.ci_snapshot_pusher.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.snapshot_gate/allowed"
}

# --- dev seeder: "Reset dev data" -------------------------------------
# Starts the dev-seed Cloud Run Job, which resets dev to dummy data. No project role: the
# gcp root grants it jobsExecutorWithOverrides and viewer on that one Job only. The overrides are for
# the dataset chosen in "Reset dev data" and nothing else. No approval step: it only touches made-up
# data in dev.
resource "google_service_account" "ci_dev_seeder" {
  project      = google_project.this.project_id
  account_id   = "ci-dev-seeder"
  display_name = "CI dev seeder (Reset dev data: start the dev-seed Job)"
}

resource "google_service_account_iam_member" "ci_dev_seeder_wif" {
  service_account_id = google_service_account.ci_dev_seeder.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.dev_seed_gate/allowed"
}

# --- dev tester: the test job of "Dev behavioural tests" ----------------
# Reads the addresses of dev's two staff test accounts, so the tests can sign in as a Moderator and
# an Admin. No project role: the gcp root grants it those two secrets only (test_staff.tf).
resource "google_service_account" "ci_dev_tester" {
  project      = google_project.this.project_id
  account_id   = "ci-dev-tester"
  display_name = "CI dev tester (Dev behavioural tests: staff test addresses)"
}

resource "google_service_account_iam_member" "ci_dev_tester_wif" {
  service_account_id = google_service_account.ci_dev_tester.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.dev_test_gate/allowed"
}

# --- deployer: manual applies ----------------------------------------------
# Only what the gcp, cluster, stripe, axiom, cloudflare and openrouter roots manage. It can't read secret values
# or backups (custom roles below leave out versions.access and objects.*), except
# the keys the stripe, axiom, cloudflare and openrouter roots run with (their files here), and it
# can only grant the one project role Terraform uses. GKE admin still lets it
# read in-cluster Kubernetes Secrets, which ESO fills from Secret Manager.
resource "google_service_account" "tf_deployer" {
  project      = google_project.this.project_id
  account_id   = "tf-deployer"
  display_name = "Terraform deployer (manual apply job)"
}

# Per-resource permissions only: the grant below is conditioned on the
# resource's name. Create and list are authorised against the parent project,
# where a secret or bucket name doesn't exist, so they're in tf_parent instead.
resource "google_project_iam_custom_role" "tf_secrets" {
  project = google_project.this.project_id
  role_id = "terraformSecretsManager"
  title   = "Terraform: manage secrets without reading them"
  permissions = [
    "secretmanager.secrets.delete",
    "secretmanager.secrets.get",
    "secretmanager.secrets.getIamPolicy",
    "secretmanager.secrets.setIamPolicy",
    "secretmanager.secrets.update",
    "secretmanager.versions.add",
    "secretmanager.versions.destroy",
    "secretmanager.versions.disable",
    "secretmanager.versions.enable",
    "secretmanager.versions.get",
    "secretmanager.versions.list",
  ]
}

resource "google_project_iam_custom_role" "tf_buckets" {
  project = google_project.this.project_id
  role_id = "terraformBucketsManager"
  title   = "Terraform: manage buckets without reading objects"
  permissions = [
    "storage.buckets.delete",
    "storage.buckets.get",
    "storage.buckets.getIamPolicy",
    "storage.buckets.setIamPolicy",
    "storage.buckets.update",
  ]
}

resource "google_project_iam_member" "tf_deployer" {
  for_each = toset([
    "roles/viewer", # read everything for refresh (no secret values, no objects)
    "roles/artifactregistry.admin",
    "roles/compute.networkAdmin",
    "roles/compute.securityAdmin", # firewall rules
    "roles/container.admin",       # cluster + Kubernetes objects
    "roles/iam.serviceAccountAdmin",
    "roles/iam.serviceAccountUser", # run Cloud Run / GKE nodes as their service accounts
    "roles/run.admin",
    "roles/cloudscheduler.admin",       # the housekeeping Job's nightly trigger (modules/gcp/housekeeping.tf)
    "roles/pubsub.admin",               # media ready's topics, subscriptions and their grants (modules/gcp/media.tf)
    "roles/monitoring.dashboardEditor", # dashboards (modules/gcp/monitoring.tf)
    # The media worker's workload identity pool (modules/gcp/worker_identity.tf). Project-wide, as
    # Google can't limit it to one pool by name; it adds no reach the deployer lacks
    # (iam.serviceAccountAdmin already lets it change who may act as any account).
    "roles/iam.workloadIdentityPoolAdmin",
  ])
  project = google_project.this.project_id
  role    = each.value
  member  = google_service_account.tf_deployer.member
}

# Creating and listing secrets and buckets: checked on the project, so these
# can't be (and needn't be) limited by name. Creating a new resource gives no
# access to an existing one, and lists show names only.
resource "google_project_iam_custom_role" "tf_parent" {
  project = google_project.this.project_id
  role_id = "terraformParentScoped"
  title   = "Terraform: create and list secrets and buckets"
  permissions = [
    "secretmanager.secrets.create",
    "secretmanager.secrets.list",
    "storage.buckets.create",
    "storage.buckets.list",
  ]
}

resource "google_project_iam_member" "tf_deployer_parent" {
  project = google_project.this.project_id
  role    = google_project_iam_custom_role.tf_parent.name
  member  = google_service_account.tf_deployer.member
}

# The per-resource grants exclude what only developers may touch, because each
# role includes setIamPolicy: without the conditions the deployer could grant
# itself access to them. Excluded: the state bucket (bucket IAM and settings;
# this root owns it), so it can't lift the dev/bunny/ condition in state.tf; and
# every `bunny-*` secret and its versions (the account key in bunny.tf and the
# app keys from the bunny root), so it can't grant itself versions.access on
# them. Neither the gcp nor the cluster root manages either.
#
# Each expression applies the name check only to its own resource types
# (Google's recommended pattern), so a permission checked on another type is
# never caught by a missing name. Secret names use the project number; the
# project ID form is excluded too, in case a check uses it. tf-bunny gets the
# exact opposite (only-bunny-secrets, tf_bunny.tf). The posture scan's results bucket (posture.tf)
# is excluded like the state bucket, so the deployer can't grant itself or anyone the findings.
locals {
  bunny_secret_prefixes = [
    "projects/${google_project.this.number}/secrets/bunny-",
    "projects/${google_project.this.project_id}/secrets/bunny-",
  ]
  deployer_fences = {
    secrets = {
      role  = google_project_iam_custom_role.tf_secrets.name
      title = "not-bunny-secrets"
      expression = join(" || ", [
        "!(resource.type == 'secretmanager.googleapis.com/Secret' || resource.type == 'secretmanager.googleapis.com/SecretVersion')",
        "(${join(" && ", [for p in local.bunny_secret_prefixes : "!resource.name.startsWith('${p}')"])})",
      ])
    }
    buckets = {
      role  = google_project_iam_custom_role.tf_buckets.name
      title = "not-state-or-posture-bucket"
      expression = join(" || ", [
        "resource.type != 'storage.googleapis.com/Bucket'",
        "(resource.name != 'projects/_/buckets/${google_storage_bucket.tfstate.name}' && resource.name != 'projects/_/buckets/${google_storage_bucket.posture.name}')",
      ])
    }
  }
}

resource "google_project_iam_member" "tf_deployer_custom" {
  for_each = local.deployer_fences

  project = google_project.this.project_id
  role    = each.value.role
  member  = google_service_account.tf_deployer.member

  condition {
    title      = each.value.title
    expression = each.value.expression
  }

  # A changed condition replaces the grant. Old and new conditions are separate bindings, so the
  # new one is added before the old one goes: no moment without the role, which would fail a
  # tofu-apply.yml run that changes a secret or bucket at that time.
  lifecycle {
    create_before_destroy = true
  }
}

# The media worker's certificate authority key (modules/gcp/worker_identity.tf): make and manage
# the worker-identity key ring and its keys and their IAM, and nothing in any other key ring (the
# tofu-state and tofu-bunny keys stay out of reach). The role itself can't sign, but setting the
# key's IAM means the deployer could grant itself signing; accepted (Joel 2026-11-09): it
# already deploys every service and is trusted to manage the signing setup.
resource "google_project_iam_custom_role" "tf_worker_kms" {
  project = google_project.this.project_id
  role_id = "terraformWorkerKms"
  title   = "Terraform: the worker-identity KMS key ring only"
  permissions = [
    "cloudkms.cryptoKeys.create",
    "cloudkms.cryptoKeys.get",
    "cloudkms.cryptoKeys.getIamPolicy",
    "cloudkms.cryptoKeys.setIamPolicy",
    "cloudkms.cryptoKeys.update",
    "cloudkms.cryptoKeyVersions.get",
    "cloudkms.cryptoKeyVersions.list",
    "cloudkms.keyRings.create",
    "cloudkms.keyRings.get",
    "cloudkms.keyRings.getIamPolicy",
  ]
}

locals {
  worker_key_ring = "projects/${google_project.this.project_id}/locations/${var.region}/keyRings/worker-identity"
}

resource "google_project_iam_member" "tf_deployer_worker_kms" {
  project = google_project.this.project_id
  role    = google_project_iam_custom_role.tf_worker_kms.name
  member  = google_service_account.tf_deployer.member

  # Creating a key ring is checked on its location (not a KMS key ring, so allowed); everything on
  # a key ring, key or version only inside worker-identity.
  condition {
    title = "only-worker-identity-key-ring"
    expression = join(" || ", [
      "!(resource.type == 'cloudkms.googleapis.com/KeyRing' || resource.type == 'cloudkms.googleapis.com/CryptoKey' || resource.type == 'cloudkms.googleapis.com/CryptoKeyVersion')",
      "resource.name == '${local.worker_key_ring}'",
      "resource.name.startsWith('${local.worker_key_ring}/')",
    ])
  }
}

# Log-based metrics (modules/gcp/worker_identity.tf): metrics only, not sinks or exclusions.
resource "google_project_iam_custom_role" "tf_log_metrics" {
  project = google_project.this.project_id
  role_id = "terraformLogMetrics"
  title   = "Terraform: log-based metrics"
  permissions = [
    "logging.logMetrics.create",
    "logging.logMetrics.delete",
    "logging.logMetrics.get",
    "logging.logMetrics.list",
    "logging.logMetrics.update",
  ]
}

resource "google_project_iam_member" "tf_deployer_log_metrics" {
  project = google_project.this.project_id
  role    = google_project_iam_custom_role.tf_log_metrics.name
  member  = google_service_account.tf_deployer.member
}

# Project IAM admin, limited to granting the GKE node role (modules/gcp/gke.tf) and the media
# worker's permission to write log entries (modules/gcp/media.tf; logging build), so the
# deployer can't grant itself or anyone else more. Log Writer only adds log entries: it can't
# read, change or delete logs or their settings.
resource "google_project_iam_member" "tf_deployer_project_iam" {
  project = google_project.this.project_id
  role    = "roles/resourcemanager.projectIamAdmin"
  member  = google_service_account.tf_deployer.member

  condition {
    title      = "only-gke-node-and-log-writer-roles"
    expression = "api.getAttribute('iam.googleapis.com/modifiedGrantsByRole', []).hasOnly(['roles/container.defaultNodeServiceAccount', 'roles/logging.logWriter'])"
  }
}

resource "google_service_account_iam_member" "tf_deployer_wif" {
  service_account_id = google_service_account.tf_deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.deploy_gate/allowed"
}

# Developers can run OpenTofu as the CI identities, to reproduce CI or check
# that the deployer's roles are enough before relying on them. tools/scripts/tf.sh
# impersonates tf-deployer (gcp, images, cluster) and tf-bunny (bunny) by default.
# Owner has no iam.serviceAccounts.getAccessToken, so these grants are needed.
locals {
  impersonation_targets = {
    planner  = google_service_account.tf_planner.name
    deployer = google_service_account.tf_deployer.name
    bunny    = google_service_account.tf_bunny.name
    posture  = google_service_account.ci_posture_scan.name # run the scan locally as CI does
  }
}

resource "google_service_account_iam_member" "developers_impersonate" {
  for_each = {
    for pair in setproduct(keys(local.impersonation_targets), var.developers) :
    "${pair[0]}/${pair[1]}" => { sa = pair[0], member = pair[1] }
  }

  service_account_id = local.impersonation_targets[each.value.sa]
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = each.value.member
}
