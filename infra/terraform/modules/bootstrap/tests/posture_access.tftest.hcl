# The weekly Prowler check's identity (posture.tf) reads settings, not contents, and its results
# bucket's contents are closed to every CI identity but the scan itself, which may only add to them.
# Mock providers: no Google access.

mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      email  = "mock-account@heisreal-dev.iam.gserviceaccount.com"
      name   = "projects/heisreal-dev/serviceAccounts/mock-account@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:mock-account@heisreal-dev.iam.gserviceaccount.com"
    }
  }
  mock_data "google_iam_policy" {
    defaults = { policy_data = "{\"bindings\":[]}" }
  }
}
mock_provider "google" {
  alias = "billing"
}

variables {
  project_id             = "heisreal-dev"
  project_name           = "He Is Real dev"
  environment            = "dev"
  org_id                 = "463617123121"
  billing_account        = "000000-000000-000000"
  github_repository      = "He-Is-Real/monorepo"
  github_repository_id   = "1"
  budget_amount          = 15
  budget_alert_fractions = [0.2]
  budget_alert_email     = "budget@example.com"
  developers             = ["user:dev@heisreal.today"]
}

run "scan_reads_settings_not_contents" {
  command = plan

  # Lists, gets and IAM policies only: nothing that runs, changes or impersonates.
  assert {
    condition = alltrue([
      for p in google_project_iam_custom_role.posture_reader.permissions :
      can(regex("\\.(list|get|getIamPolicy)$", p))
    ])
    error_message = "The posture scan may only list, get and read IAM policies."
  }
  # No secret value, stored object (backups, media, state), log entry, table row, anything inside
  # the cluster, or key string, even through a "get".
  assert {
    condition = alltrue([
      for p in google_project_iam_custom_role.posture_reader.permissions :
      !can(regex("^(storage\\.objects\\.|storage\\.managedFolders\\.|secretmanager\\.versions\\.|logging\\.(logEntries|privateLogEntries|views|logs)\\.|bigquery\\.(tables\\.getData|jobs\\.)|cloudsql\\.(backupRuns|databases)\\.|apikeys\\.keys\\.getKeyString|artifactregistry\\.|cloudbuild\\.|run\\.(jobs|executions|revisions|services\\.get$)|container\\.(?:[a-z]+\\.)?(secrets|pods|configMaps|thirdPartyObjects)|container\\.clusters\\.get$)", p))
    ])
    error_message = "The posture scan must not read secret values, objects, logs, table rows, cluster contents or key strings."
  }
  # The one project role it holds is this one.
  assert {
    condition     = google_project_iam_member.ci_posture_scan.role == google_project_iam_custom_role.posture_reader.name
    error_message = "ci-posture-scan holds only the posture reader role in the project."
  }
  # Only cloud-posture.yml on main (tests/posture-gate.test.mjs checks the claims).
  assert {
    condition     = google_service_account_iam_member.ci_posture_scan_wif.member == "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.posture_gate/allowed"
    error_message = "Only the posture gate may act as ci-posture-scan."
  }
}

run "results_bucket_is_private" {
  command = plan
  override_resource {
    target = google_service_account.ci_posture_scan
    values = {
      name   = "projects/heisreal-dev/serviceAccounts/ci-posture-scan@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:ci-posture-scan@heisreal-dev.iam.gserviceaccount.com"
    }
  }
  override_resource {
    target = google_service_account.tf_planner
    values = {
      name   = "projects/heisreal-dev/serviceAccounts/tf-planner@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:tf-planner@heisreal-dev.iam.gserviceaccount.com"
    }
  }

  assert {
    condition     = google_storage_bucket.posture.location == "europe-west2" && google_storage_bucket.posture.public_access_prevention == "enforced" && google_storage_bucket.posture.uniform_bucket_level_access
    error_message = "The results stay in London, private, with bucket-level access only."
  }
  # A locked retention policy could never be removed or shortened.
  assert {
    condition     = google_storage_bucket.posture.retention_policy[0].is_locked == false
    error_message = "The results bucket's retention policy stays unlocked."
  }
  # Authoritative policy: one identity adds results, one reads the bucket's settings, and none reads
  # a result. Developers read them through storage.admin on the project (state.tf).
  assert {
    condition = toset([
      for b in data.google_iam_policy.posture.binding : "${b.role} ${join(",", b.members)}"
      ]) == toset([
      "roles/storage.objectCreator serviceAccount:ci-posture-scan@heisreal-dev.iam.gserviceaccount.com",
      "roles/storage.bucketViewer serviceAccount:tf-planner@heisreal-dev.iam.gserviceaccount.com",
    ])
    error_message = "On the results bucket the scan may only add results, and the drift plan may only read its settings."
  }
  # tf-deployer's bucket role (with setIamPolicy) stops at this bucket and the state bucket.
  assert {
    condition = google_project_iam_member.tf_deployer_custom["buckets"].condition[0].expression == join(" || ", [
      "resource.type != 'storage.googleapis.com/Bucket'",
      "(resource.name != 'projects/_/buckets/heisreal-dev-tfstate' && resource.name != 'projects/_/buckets/heisreal-dev-posture')",
    ])
    error_message = "tf-deployer can't change the results bucket's access."
  }
}
