# Who Google writes to about security problems and suspensions (SFD-4). At organisation level, so
# every project inherits them, later ones too. Organization Administrator already includes the
# rights to manage contacts, so access.tf grants nothing for this. The API is enabled by the
# bootstrap root, on the quota project live/org names.
resource "google_essential_contacts_contact" "notices" {
  for_each = toset(var.notice_emails)

  parent                              = "organizations/${var.org_id}"
  email                               = each.value
  language_tag                        = "en-GB"
  notification_category_subscriptions = ["SECURITY", "SUSPENSION"]
}
