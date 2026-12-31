# Monthly budget for this project. Alert emails go to var.budget_alert_email and
# the project's owners at each threshold, whatever their billing role. Alerts only:
# nothing is stopped automatically, and billing is never unlinked.

resource "google_monitoring_notification_channel" "budget_email" {
  project      = google_project.this.project_id
  display_name = "Budget alerts"
  type         = "email"
  labels       = { email_address = var.budget_alert_email }

  depends_on = [google_project_service.this]
}

resource "google_billing_budget" "monthly" {
  provider = google.billing

  billing_account = var.billing_account
  display_name    = "${var.project_id} monthly"

  budget_filter {
    projects               = ["projects/${google_project.this.number}"]
    calendar_period        = "MONTH"
    credit_types_treatment = "INCLUDE_ALL_CREDITS"
  }

  amount {
    specified_amount {
      # No currency_code: uses the billing account's currency.
      units = tostring(var.budget_amount)
    }
  }

  dynamic "threshold_rules" {
    for_each = toset(concat(var.budget_alert_fractions, [1.0]))
    content {
      threshold_percent = threshold_rules.value
      spend_basis       = "CURRENT_SPEND"
    }
  }

  all_updates_rule {
    monitoring_notification_channels = [google_monitoring_notification_channel.budget_email.id]
    enable_project_level_recipients  = true # the project's owners
    disable_default_iam_recipients   = true # the billing account's admins and users
  }

  lifecycle {
    create_before_destroy = true # a new billing account gets its alert before the old one goes
  }

  depends_on = [google_project_service.this]
}
