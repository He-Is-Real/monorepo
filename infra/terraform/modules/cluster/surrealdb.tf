# SurrealDB from the Kustomize overlay, with the replica count controlled
# here (var.surrealdb_replicas) so stopping/starting is a Terraform change.

locals {
  overlay_settings = {
    for kv in regexall("(?m)^([A-Z_]+)=(.*)$", file("${var.surrealdb_overlay_path}/settings.env")) :
    kv[0] => kv[1]
  }
}

# The NetworkPolicy's Cloud Run range must cover the run subnet, and may be wider: when the
# subnet grows, the policy is widened first (one apply), then the subnet and its services
# (the next), so new instances never start outside the policy.
locals {
  overlay_run_cidr  = lookup(local.overlay_settings, "RUN_SUBNET_CIDR", "")
  expected_run_cidr = lookup(var.surrealdb_expected_settings, "RUN_SUBNET_CIDR", "")
  overlay_covers_run = try(
    tonumber(split("/", local.overlay_run_cidr)[1]) <= tonumber(split("/", local.expected_run_cidr)[1]) &&
    cidrhost(format("%s/%s", split("/", local.expected_run_cidr)[0], split("/", local.overlay_run_cidr)[1]), 0) == cidrhost(local.overlay_run_cidr, 0),
    false
  )
}

data "kustomization_overlay" "surrealdb" {
  resources = [var.surrealdb_overlay_path]

  lifecycle {
    precondition {
      condition = alltrue([for k, v in var.surrealdb_expected_settings :
        k == "RUN_SUBNET_CIDR" ? local.overlay_covers_run : lookup(local.overlay_settings, k, null) == v
      ])
      error_message = "settings.env in the overlay doesn't match Terraform: expected ${jsonencode(var.surrealdb_expected_settings)} (RUN_SUBNET_CIDR may be wider than the run subnet, never narrower)."
    }
  }

  # Mount the identity config's Secret and restart when it changes (identity.tf).
  patches {
    patch = module.identity.statefulset_patch
  }

  patches {
    target {
      kind = "StatefulSet"
      name = "surrealdb"
    }
    patch = jsonencode([{
      op    = "replace"
      path  = "/spec/replicas"
      value = var.surrealdb_replicas
    }])
  }
}

# Apply in dependency order: namespaces/CRDs, then everything else, then
# webhooks (kbst's priority groups).
resource "kustomization_resource" "p0" {
  for_each = data.kustomization_overlay.surrealdb.ids_prio[0]
  manifest = data.kustomization_overlay.surrealdb.manifests[each.value]

  depends_on = [helm_release.external_secrets] # ExternalSecret/SecretStore CRDs
}

locals {
  quota_ids = toset([
    for id in data.kustomization_overlay.surrealdb.ids_prio[1] : id
    if jsondecode(data.kustomization_overlay.surrealdb.manifests[id]).kind == "ResourceQuota"
  ])
}

resource "kustomization_resource" "p1" {
  # Everything but the quota (below) and the templates applied as hashed copies: the migrate Job
  # (migration.tf), and the init template and its ExternalSecret (identity.tf).
  for_each = setsubtract(
    data.kustomization_overlay.surrealdb.ids_prio[1],
    setunion(local.quota_ids, [local.migrate_template_id, local.init_template_id, local.init_secret_id]),
  )
  manifest = data.kustomization_overlay.surrealdb.manifests[each.value]

  wait = false

  depends_on = [kustomization_resource.p0]
}

# After the workloads: the quota refuses new pods without the limits it names, so if a workload's
# update failed after the quota's, SurrealDB could not start again after its next Spot restart.
resource "kustomization_resource" "quota" {
  for_each = local.quota_ids
  manifest = data.kustomization_overlay.surrealdb.manifests[each.value]

  depends_on = [kustomization_resource.p1]
}

moved {
  from = kustomization_resource.p1["_/ResourceQuota/database/database-cap"]
  to   = kustomization_resource.quota["_/ResourceQuota/database/database-cap"]
}

resource "kustomization_resource" "p2" {
  for_each = data.kustomization_overlay.surrealdb.ids_prio[2]
  manifest = data.kustomization_overlay.surrealdb.manifests[each.value]

  depends_on = [kustomization_resource.p1]
}

# On-demand backup: a one-off Job from the CronJob's own template (same
# identity, export and upload), so a backup can be taken without kubectl.
locals {
  backup_cronjob = one([
    for m in values(data.kustomization_overlay.surrealdb.manifests) : jsondecode(m)
    if jsondecode(m).kind == "CronJob" && jsondecode(m).metadata.name == "surrealdb-backup"
  ])
}

resource "kustomization_resource" "backup_now" {
  count = var.backup_run == "" ? 0 : 1

  manifest = jsonencode({
    apiVersion = "batch/v1"
    kind       = "Job"
    metadata = {
      name      = "surrealdb-backup-${var.backup_run}"
      namespace = local.backup_cronjob.metadata.namespace
      labels    = local.backup_cronjob.metadata.labels
    }
    spec = local.backup_cronjob.spec.jobTemplate.spec
  })

  depends_on = [kustomization_resource.p1]
}
