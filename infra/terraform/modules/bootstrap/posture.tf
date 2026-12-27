# The weekly check of the project's settings with Prowler (SCN-4 A, owner 26 December 2026;
# .github/workflows/cloud-posture.yml, tools/scripts/cloud-posture.sh). Its identity reads settings,
# not contents, and only that workflow on main may use it. Its results go to a private bucket here,
# because the repository's logs and artifacts are public.

# --- Identity ---------------------------------------------------------------------------------
resource "google_service_account" "ci_posture_scan" {
  project      = google_project.this.project_id
  account_id   = "ci-posture-scan"
  display_name = "CI posture scan (Prowler, weekly: reads settings, not contents)"
}

# Exactly the calls Prowler 5.55's Google Cloud checks make (traced on heisreal-dev, 26 December
# 2026), each a list, get or getIamPolicy of settings. Not roles/viewer: it also lists log entries,
# and on a bucket with the default bindings reads its objects. Nothing here reads a secret's value,
# a stored object (backups, media, state), a log entry, a table's rows or anything in the cluster;
# tests/posture_access.tftest.hcl keeps it so. monitoring.timeSeries.list reads metrics (numbers,
# no log text): Prowler asks only for which service accounts and keys made calls.
locals {
  posture_permissions = [
    "accessapproval.settings.get",
    "apikeys.keys.list", # key settings; the key strings need apikeys.keys.getKeyString
    "appengine.applications.get",
    "appengine.services.list",
    "appengine.versions.list",
    "bigquery.datasets.get",
    "bigquery.tables.get", # a table's settings and schema; rows need bigquery.tables.getData
    "bigquery.tables.list",
    "cloudfunctions.functions.getIamPolicy",
    "cloudfunctions.functions.list",
    "cloudfunctions.locations.list",
    "cloudkms.cryptoKeys.getIamPolicy",
    "cloudkms.cryptoKeys.list",
    "cloudkms.keyRings.list",
    "cloudkms.locations.list",
    "cloudsql.instances.list",
    "compute.addresses.list",
    "compute.backendServices.list",
    "compute.firewalls.list",
    "compute.images.list",
    "compute.instanceGroupManagers.list",
    "compute.instances.list",
    "compute.networks.list",
    "compute.projects.get",
    "compute.regionBackendServices.list",
    "compute.regionUrlMaps.list",
    "compute.regions.list",
    "compute.snapshots.list",
    "compute.subnetworks.list",
    "compute.urlMaps.list",
    "compute.zones.list",
    "container.clusters.list", # cluster settings; nothing inside the cluster
    "dataproc.clusters.list",
    "dns.managedZones.list",
    "dns.policies.list",
    "iam.serviceAccountKeys.list", # key ids and dates; never key material
    "iam.serviceAccounts.list",
    "iam.workloadIdentityPoolProviders.list",
    "iam.workloadIdentityPools.list",
    "logging.logMetrics.list",
    "logging.sinks.list",
    "monitoring.alertPolicies.list",
    "monitoring.timeSeries.list",
    "notebooks.instances.list",
    "notebooks.locations.list",
    "resourcemanager.projects.get",
    "resourcemanager.projects.getIamPolicy",
    "run.services.getIamPolicy",
    "secretmanager.secrets.getIamPolicy",
    "secretmanager.secrets.list", # names and settings; values need secretmanager.versions.access
    "serviceusage.services.get",
    "serviceusage.services.list",
    "storage.buckets.getIamPolicy",
    "storage.buckets.list", # bucket settings; objects need storage.objects.*
  ]
}

resource "google_project_iam_custom_role" "posture_reader" {
  project     = google_project.this.project_id
  role_id     = "postureReader"
  title       = "Posture scan: read settings, not contents"
  permissions = local.posture_permissions
}

resource "google_project_iam_member" "ci_posture_scan" {
  project = google_project.this.project_id
  role    = google_project_iam_custom_role.posture_reader.name
  member  = google_service_account.ci_posture_scan.member
}

# Only cloud-posture.yml on main, scheduled or run by hand (posture_gate.cel.tftpl;
# tests/posture-gate.test.mjs).
resource "google_service_account_iam_member" "ci_posture_scan_wif" {
  service_account_id = google_service_account.ci_posture_scan.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.pool}/attribute.posture_gate/allowed"
}

# --- Results ----------------------------------------------------------------------------------
# One archive a week, about 150 KB. London, private. Kept a year; the 90-day retention policy
# (not locked) stops anyone deleting a recent scan's results by mistake.
resource "google_storage_bucket" "posture" {
  project                     = google_project.this.project_id
  name                        = "${var.project_id}-posture"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = merge(local.labels, { component = "posture" })

  # Each run writes a new object and the scan identity can't replace one, so versions only
  # record a developer's change.
  versioning {
    enabled = true
  }

  # Not locked: a locked policy can never be removed or shortened, even by a developer.
  retention_policy {
    retention_period = 7776000 # 90 days
    is_locked        = false
  }

  lifecycle_rule {
    condition {
      age = 365
    }
    action {
      type = "Delete"
    }
  }

  lifecycle_rule {
    condition {
      days_since_noncurrent_time = 30
      with_state                 = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.this]
}

# Authoritative: replaces the default "project viewers can read objects" bindings. The scan may
# only add results (no read, list, replace or delete); developers read them through their
# project-level storage.admin (state.tf). tf-deployer can't change this policy (ci_identity.tf,
# deployer_fences). tf-planner, which any workflow may use, reads the bucket's settings, never a result.
data "google_iam_policy" "posture" {
  binding {
    role    = "roles/storage.objectCreator"
    members = [google_service_account.ci_posture_scan.member]
  }
  # The bootstrap drift plan refreshes the bucket itself (storage.buckets.get), as in state.tf.
  binding {
    role    = "roles/storage.bucketViewer"
    members = [google_service_account.tf_planner.member]
  }
}

resource "google_storage_bucket_iam_policy" "posture" {
  bucket      = google_storage_bucket.posture.name
  policy_data = data.google_iam_policy.posture.policy_data
}
