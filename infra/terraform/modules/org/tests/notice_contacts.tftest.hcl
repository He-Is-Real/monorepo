# Google's security and suspension notices about any project go to the listed inboxes, and to
# heisreal.today addresses only. Mock provider: no Google access.

mock_provider "google" {}

variables {
  org_id               = "463617123121"
  allowed_locations    = ["in:gb-locations"]
  log_storage_location = "europe-west2"
  admins               = ["user:joel@heisreal.today"]
  notice_emails        = ["info@heisreal.today", "joel@heisreal.today"]
}

run "both_inboxes_get_security_and_suspension_notices" {
  command = plan

  assert {
    condition = (
      toset([for c in google_essential_contacts_contact.notices : c.email]) ==
      toset(["info@heisreal.today", "joel@heisreal.today"])
    )
    error_message = "Both inboxes are contacts."
  }
  assert {
    condition = alltrue([
      for c in google_essential_contacts_contact.notices :
      c.parent == "organizations/463617123121" &&
      toset(c.notification_category_subscriptions) == toset(["SECURITY", "SUSPENSION"])
    ])
    error_message = "Each contact gets security and suspension notices for the whole organisation."
  }
}

run "someone_must_get_the_notices" {
  command = plan
  variables {
    notice_emails = []
  }
  expect_failures = [var.notice_emails]
}

run "only_heisreal_today_inboxes" {
  command = plan
  variables {
    notice_emails = ["someone@gmail.com"]
  }
  expect_failures = [var.notice_emails]
}
