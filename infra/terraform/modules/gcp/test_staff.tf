# Dev's two staff test accounts, a Moderator and an Admin (DVT1), so automated tests on dev can act
# as staff. With their `+clerk_test` addresses Clerk's development instance takes one fixed, public
# code and sends no email, so the address is the secret. Each is made here with a 40-character
# random part and sent write-only, so it is never in state or plans. Dev only: they exist with
# var.dev_seed, which refuses any other project. The accounts themselves are made, and put right
# on every reset, by the dev-seed Job (apps/dev-seed/src/app/staff.ts).
#
# Bump var.test_staff_rotation to change both addresses; the next reset deletes the old accounts.
locals {
  test_staff_secrets = toset(var.dev_seed ? ["test-moderator-email", "test-admin-email"] : [])

  # Who reads the addresses: dev-seed, and the test job of "Dev behavioural tests". Developers read
  # them as project owners.
  test_staff_readers = merge(
    { for a in google_service_account.dev_seed : "dev-seed" => a.member },
    var.ci_dev_tester_email == "" ? {} : { ci-dev-tester = "serviceAccount:${var.ci_dev_tester_email}" },
  )
}

resource "google_secret_manager_secret" "test_staff" {
  for_each = local.test_staff_secrets

  project   = var.project_id
  secret_id = each.value
  labels    = merge(local.labels, { component = "dev-seed" })

  replication {
    user_managed {
      replicas {
        location = var.region # GDPR: stays in the UK
      }
    }
  }
}

ephemeral "random_password" "test_staff" {
  for_each = local.test_staff_secrets

  length  = 40
  upper   = false # Clerk keeps addresses in lower case
  special = false
}

resource "google_secret_manager_secret_version" "test_staff" {
  for_each = local.test_staff_secrets

  secret                 = google_secret_manager_secret.test_staff[each.value].id
  secret_data_wo         = "${ephemeral.random_password.test_staff[each.value].result}+clerk_test@heisreal.today"
  secret_data_wo_version = var.test_staff_rotation
}

resource "google_secret_manager_secret_iam_member" "test_staff" {
  for_each = {
    for pair in setproduct(local.test_staff_secrets, keys(local.test_staff_readers)) :
    "${pair[0]}/${pair[1]}" => { secret = pair[0], member = local.test_staff_readers[pair[1]] }
  }

  project   = var.project_id
  secret_id = google_secret_manager_secret.test_staff[each.value.secret].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = each.value.member
}

# dev-seed makes the accounts in Clerk's development instance.
resource "google_secret_manager_secret_iam_member" "dev_seed_clerk_key" {
  count = var.dev_seed ? 1 : 0

  project   = var.project_id
  secret_id = google_secret_manager_secret.clerk_secret_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.dev_seed[0].member
}
