# The project's own logs (Cloud Run, GKE and SurrealDB output, request logs with visitors'
# IP addresses) are stored in London. Google creates every project's `_Default` log bucket in
# `global` and a bucket's location is fixed at creation, so we add a London bucket and point the
# existing `_Default` sink at it, in place. Old entries in the global `_Default` bucket expire on
# their own (30 days); Logs Explorer's project scope reads both buckets meanwhile.
#
# Google's audit logs (`_Required` sink and bucket, 400 days) are untouched: neither can be
# changed. Only a project created after the organisation's default log location is London
# (modules/org, applied from live/org) gets a London `_Required` bucket.

locals {
  # Everything except Google's audit logs, which the `_Required` sink takes. The same filter
  # Google gives `_Default`, so nothing is lost or stored twice.
  default_sink_filter = join(" AND ", [for log_id in [
    "cloudaudit.googleapis.com/activity",
    "externalaudit.googleapis.com/activity",
    "cloudaudit.googleapis.com/system_event",
    "externalaudit.googleapis.com/system_event",
    "cloudaudit.googleapis.com/access_transparency",
    "externalaudit.googleapis.com/access_transparency",
  ] : "NOT LOG_ID(\"${log_id}\")"])

  # The addresses that carry a search (RE2):
  # - web's Stories and moderation pages, api-public-read's browse and api-admin's moderation list,
  #   with a `q` or `theme` query parameter;
  # - web's Block list page with any query at all: it holds blocked emails and IP addresses;
  # - web's sign-in and agreement steps whose `redirect_url` returns to Stories, moderation or the
  #   Block list with any query. Its `/` and `?` are plain or percent-encoded, twice when one step is
  #   inside another. Only old links return to the Block list with one (apps/web/src/lib/return-path.ts).
  # Anchored to those paths so adding `?q=` to any other address can't hide its request line.
  slash = "(/|%(25)*2F)"
  search_addresses = join("", [
    "(?i)^https?://[^/]+/+(",
    join("|", [
      "(stories|moderation|v1/stories|v1/moderation/stories)/?[?]([^#]*&)?(q|theme)=",
      "admin/+block-list/*[?]",
      join("", [
        "(sign-in|consent/terms|consent/testimony)/?[?]([^#]*&)?redirect_url=[^&]*",
        "${local.slash}(stories|moderation|admin${local.slash}+block-list)${local.slash}*([?]|%(25)*3F)",
      ]),
    ]),
    ")",
  ])
  search_request_lines_filter = join(" AND ", [
    "LOG_ID(\"run.googleapis.com/requests\")",
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.service_name=(\"web\" OR \"api-public-read\" OR \"api-admin\")",
    "httpRequest.requestUrl=~\"${local.search_addresses}\"",
  ])
}

resource "google_logging_project_bucket_config" "default" {
  project        = google_project.this.project_id
  bucket_id      = "default-${var.region}"
  location       = var.region # GDPR: stays in the UK
  retention_days = 30
  description    = "The _Default sink's logs, in ${var.region} (D101)."

  # Deleting a bucket deletes its logs after 7 days; refuse it rather than lose them.
  deletion_policy = "PREVENT"
}

# Google's `_Default` sink, adopted with an import block in the live root. Only its destination
# changes; deleting it would stop storing the project's logs, so that is refused.
resource "google_logging_project_sink" "default" {
  project = google_project.this.project_id
  name    = "_Default"
  destination = join("/", [
    "logging.googleapis.com/projects", google_logging_project_bucket_config.default.project,
    "locations", google_logging_project_bucket_config.default.location,
    "buckets", google_logging_project_bucket_config.default.bucket_id,
  ])
  filter = local.default_sink_filter

  # Search words stay off Cloud Run's own request lines (Joel 2026-11-24): Cloud Run logs
  # every request's full address next to the visitor's IP, and a search address carries the words
  # (`/stories?q=…`, `/v1/stories?q=…`) or the chosen themes, our tags (`?theme=…`). Our own
  # `event: "search"` keeps the words without who searched (libs/logging). Narrow on purpose: only
  # Cloud Run's request log, only the search addresses (`search_addresses` above); everything else,
  # our services' own lines included, is stored as before. Excluded entries are never stored. A new search address needs adding here. The line of any other request names no
  # search either: web's pages send only the site's name as the referrer (apps/web/src/proxy.ts).
  exclusions {
    name        = "cloud-run-search-requests"
    description = "Cloud Run request lines for search addresses, LG-2g A."
    filter      = local.search_request_lines_filter
  }

  deletion_policy = "PREVENT"
}

# How often Google takes the database's machine back (SurrealDB on Spot; Joel, 2026-11-07). A
# log-based counter, here with the project's other logging settings (the gcp root's deployer
# can't write logging config). Free: user-defined log metrics cost nothing below Cloud
# Monitoring's free allotment, and this one ticks a few times a month at most.
#
# The filter: Compute Engine's own audit record of a reclaim, `compute.instances.preempted` in the
# `system_event` audit log, which Google writes for Autopilot's nodes too. Autopilot names this
# cluster's nodes `gk3-<cluster>-…`, and only its Spot nodes are ever preempted; every Spot Pod we
# run (SurrealDB's surrealdb-0 and External Secrets) is pinned to the same one Spot node
# (infra/k8s/surrealdb/overlays/gke-dev), so each count is a restart of the database. Seen on dev:
# three in the 30 days to 7 November 2026, all on 20 October. The services' own lines
# (`database_unavailable` / `database_available`, libs/database) say how long each one lasted.
locals {
  # The GKE cluster's name (modules/gcp, `local.name`).
  cluster_name = "heisreal-${var.environment}"
}

resource "google_logging_metric" "database_spot_reclaims" {
  project     = google_project.this.project_id
  name        = "${local.cluster_name}/database-spot-reclaims"
  description = "Spot nodes of ${local.cluster_name} reclaimed by Google (each one restarts SurrealDB)."
  filter      = <<-EOT
    logName="projects/${google_project.this.project_id}/logs/cloudaudit.googleapis.com%2Fsystem_event"
    protoPayload.methodName="compute.instances.preempted"
    protoPayload.resourceName:"/instances/gk3-${local.cluster_name}-"
  EOT

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}
