# Google's record of who read what: each read below leaves an entry in the Data Access audit log
# that names the identity, the time and what was read, never the contents (README, "Who read what",
# lists two file reads that name less). Entries go through the
# `_Default` sink (logging.tf) to the London bucket, kept 30 days. No sink copies them elsewhere.
#
# DATA_READ is the only type set:
#   secretmanager  reading a secret's value
#   storage        reading or listing objects in every bucket: backups, OpenTofu state, worker
#                  certificates, the posture scan's results
#   cloudkms       using a key: decrypting (state, plans) and signing (worker and shell certificates).
#                  Google puts encrypting in the same type
# Left out: ADMIN_READ records reads of settings, never of contents, and nearly all of them are our own
# plans. DATA_WRITE records writes, not reads. Changes to settings and access are always in Google's
# Admin Activity log.
locals {
  audited_read_services = toset([
    "cloudkms.googleapis.com",
    "secretmanager.googleapis.com",
    "storage.googleapis.com",
  ])
}

# Sets the whole audit setting for its service, so a type or an exemption added by hand shows up in
# the next plan.
resource "google_project_iam_audit_config" "reads" {
  for_each = local.audited_read_services

  project = google_project.this.project_id
  service = each.value

  # No exempted_members: a pipeline identity that is misused must show up too.
  audit_log_config {
    log_type = "DATA_READ"
  }

  depends_on = [google_project_service.this]
}
