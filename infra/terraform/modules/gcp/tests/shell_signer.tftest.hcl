# A shell on the worker machines (CWA-21, CWA-5 B): one London EC P-256 key per environment that
# only shell-signer may sign with, and only the listed callers may call shell-signer, which gets
# the same list. Mock providers.

mock_provider "google" {
  mock_resource "google_service_account" {
    defaults = {
      email  = "mock-account@heisreal-dev.iam.gserviceaccount.com"
      name   = "projects/heisreal-dev/serviceAccounts/mock-account@heisreal-dev.iam.gserviceaccount.com"
      member = "serviceAccount:mock-account@heisreal-dev.iam.gserviceaccount.com"
    }
  }
  mock_data "google_project" {
    defaults = { number = "123456789012" }
  }
  # The mock can't make IAM policy JSON; the assertion below checks the policy's input instead.
  mock_data "google_iam_policy" {
    defaults = { policy_data = "{\"bindings\":[]}" }
  }
}
mock_provider "random" {}

override_resource {
  target = google_service_account.media_worker
  values = {
    email  = "media-worker@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/media-worker@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:media-worker@heisreal-dev.iam.gserviceaccount.com"
  }
}
override_resource {
  target = google_service_account.cert_signer
  values = {
    email  = "cert-signer@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/cert-signer@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:cert-signer@heisreal-dev.iam.gserviceaccount.com"
  }
}
override_resource {
  target = google_service_account.shell_signer
  values = {
    email  = "shell-signer@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/shell-signer@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:shell-signer@heisreal-dev.iam.gserviceaccount.com"
  }
}
override_resource {
  target = google_kms_crypto_key.shell_ca
  values = {
    id = "projects/heisreal-dev/locations/europe-west2/keyRings/worker-identity/cryptoKeys/shell-ca"
  }
}
override_resource {
  target = google_iam_workload_identity_pool.workers
  values = {
    name = "projects/123456789012/locations/global/workloadIdentityPools/workers"
  }
}
override_resource {
  target = google_kms_crypto_key.worker_ca
  values = {
    id = "projects/heisreal-dev/locations/europe-west2/keyRings/worker-identity/cryptoKeys/worker-ca"
  }
}
override_resource {
  target = google_service_account.result_writer
  values = {
    email  = "workflow@heisreal-dev.iam.gserviceaccount.com"
    name   = "projects/heisreal-dev/serviceAccounts/workflow@heisreal-dev.iam.gserviceaccount.com"
    member = "serviceAccount:workflow@heisreal-dev.iam.gserviceaccount.com"
  }
}

variables {
  project_id               = "heisreal-dev"
  environment              = "dev"
  cluster_dns_domain       = "cluster.heisreal-dev.internal"
  ci_image_pusher_email    = "ci-image-pusher@heisreal-dev.iam.gserviceaccount.com"
  ci_snapshot_pusher_email = "ci-snapshot-pusher@heisreal-dev.iam.gserviceaccount.com"
  web_origins              = ["https://web-abc-nw.a.run.app"]
  clerk_issuer             = "https://example.clerk.accounts.dev"
  clerk_jwt_public_key     = "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n"
  api_public_read_media = {
    stream_library_id   = "789855"
    stream_cdn_hostname = "vz-example.b-cdn.net"
    images_cdn_hostname = "example-images.b-cdn.net"
  }
  media_ready = {
    worker_impersonators = ["user:joel@heisreal.today"]
  }
  worker_identity = {
    machines       = { "joel-pc" = {}, "church-1" = {} }
    ca_certificate = "-----BEGIN CERTIFICATE-----\nMIIBtest==\n-----END CERTIFICATE-----\n"
  }
  shell_signer = {
    callers = ["owner@example.org"]
  }
}


run "off_by_default" {
  command = plan
  variables {
    shell_signer = null
  }

  assert {
    condition = (
      length(google_kms_crypto_key.shell_ca) == 0 &&
      length(google_cloud_run_v2_service.shell_signer) == 0 &&
      length(google_cloud_run_v2_service_iam_member.shell_signer_callers) == 0
    )
    error_message = "No shell key or signer unless shell_signer is set."
  }
}

run "one_london_p256_key_only_shell_signer_uses" {
  command = plan

  assert {
    condition = (
      google_kms_crypto_key.shell_ca[0].key_ring == google_kms_key_ring.worker_identity[0].id &&
      google_kms_key_ring.worker_identity[0].location == "europe-west2" &&
      google_kms_crypto_key.shell_ca[0].purpose == "ASYMMETRIC_SIGN" &&
      google_kms_crypto_key.shell_ca[0].version_template[0].algorithm == "EC_SIGN_P256_SHA256"
    )
    error_message = "shell-ca: an EC P-256 signing key in London (ecdsa-sha2-nistp256)."
  }
  assert {
    condition = (
      length(data.google_iam_policy.shell_ca[0].binding) == 2 &&
      alltrue([for b in data.google_iam_policy.shell_ca[0].binding :
        b.members == toset(["serviceAccount:shell-signer@heisreal-dev.iam.gserviceaccount.com"])
      ]) &&
      toset([for b in data.google_iam_policy.shell_ca[0].binding : b.role]) == toset(["roles/cloudkms.signer", "roles/cloudkms.publicKeyViewer"])
    )
    error_message = "Only shell-signer may sign with shell-ca (and read its public half); nobody else is granted anything (CWA-5)."
  }
}

run "only_the_listed_callers_may_call_it" {
  command = plan

  assert {
    condition = (
      length(google_cloud_run_v2_service_iam_member.shell_signer_callers) == 1 &&
      google_cloud_run_v2_service_iam_member.shell_signer_callers["owner@example.org"].role == "roles/run.invoker" &&
      google_cloud_run_v2_service_iam_member.shell_signer_callers["owner@example.org"].member == "user:owner@example.org" &&
      google_cloud_run_v2_service.shell_signer[0].invoker_iam_disabled == false &&
      google_cloud_run_v2_service.shell_signer[0].location == "europe-west2"
    )
    error_message = "One permission per caller: run.invoker on shell-signer (London), with Cloud Run checking it."
  }
  assert {
    condition = {
      for e in google_cloud_run_v2_service.shell_signer[0].template[0].containers[0].env : e.name => e.value
      } == {
      KMS_KEY_VERSION        = "projects/heisreal-dev/locations/europe-west2/keyRings/worker-identity/cryptoKeys/shell-ca/cryptoKeyVersions/1"
      SHELL_ENVIRONMENT      = "dev"
      ALLOWED_CALLERS        = "owner@example.org"
      GCP_PROJECT            = "heisreal-dev"
      LOG_HMAC_SECRET        = "log-hmac"
      LOG_SEARCH_HMAC_SECRET = "log-search-hmac"
    }
    error_message = "shell-signer gets the key, its environment, the same caller list and the log keys' names."
  }
}
