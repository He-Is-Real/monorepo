variable "org_id" {
  description = "GCP organisation ID (heisreal.today)."
  type        = string
}

variable "allowed_locations" {
  description = <<-EOT
    Where Google Cloud may create resources in the organisation (constraints/gcp.resourceLocations):
    value groups ("in:gb-locations") or locations. Global resources (IAM, VPC networks,
    Cloud DNS, Pub/Sub topics) aren't location-bound and are never refused.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.allowed_locations) > 0
    error_message = "An empty list would allow every location."
  }
  validation {
    condition = alltrue([for l in var.allowed_locations : contains([
      "in:gb-locations", "in:europe-west2-locations",
      "europe-west2", "europe-west2-a", "europe-west2-b", "europe-west2-c",
    ], l)])
    error_message = "Only UK locations: in:gb-locations, in:europe-west2-locations, europe-west2 or its zones."
  }
}

variable "log_storage_location" {
  description = "Default location of new projects' _Default and _Required log buckets."
  type        = string

  validation {
    condition     = var.log_storage_location == "europe-west2"
    error_message = "Logs stay in the UK: log_storage_location must be europe-west2 (London)."
  }
}

variable "admins" {
  description = <<-EOT
    Who applies the org root ("user:<email>"): granted the organisation roles it needs
    (access.tf). Only heisreal.today people.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.admins) > 0
    error_message = "Someone must be able to apply the org root."
  }
  validation {
    condition     = alltrue([for m in var.admins : can(regex("^user:[a-z0-9._%+-]+@heisreal\\.today$", m))])
    error_message = "admins are heisreal.today users: user:<name>@heisreal.today."
  }
}

variable "notice_emails" {
  description = "Inboxes that get Google Cloud's security and suspension notices for every project."
  type        = list(string)

  validation {
    condition     = length(var.notice_emails) > 0
    error_message = "Someone must get Google's security and suspension notices."
  }
  # The organisation's allowedContactDomains policy refuses any other domain, but only at apply.
  validation {
    condition     = alltrue([for e in var.notice_emails : can(regex("^[a-z0-9._%+-]+@heisreal\\.today$", e))])
    error_message = "notice_emails are heisreal.today addresses."
  }
}
