# Dashboard "Jobs" (rebuilt from scratch with the building-dashboards skill, Joel 30 Nov 2026).
# Question: did last night's background work finish, and did anything fail? Reader: Joel, each
# morning. Housekeeping's chores, and the media jobs (DASH-4, Joel 1 Dec 2026: "empty boxes are
# fine for now"): no `job` event has reached Axiom yet, so the four media charts stay empty until
# the first media job runs.
#
# The media charts read `job.name`, `job.duration_ms` and `error.retriable` through
# column_ifexists(): Axiom has never received those fields, and a plain read fails ("invalid
# field") instead of drawing an empty box. Read them plainly (and drop the check's warnings) once
# job events arrive. A job's kind is its service and `job.name` (media-worker media.check), or the
# result writer's route.
#
# Housekeeping writes one line per chore per run (`task`), at ERROR when the chore failed or some
# of its deletions did (apps/housekeeping/src/app/tasks.ts). Red above 0 failed chores (DASH-5).
#
# Dashboards are made here only, never in Axiom's own editor: a hand-made one is lost or drifts
# from this file.
locals {
  jobs_charts = [
    {
      id = "about", type = "Note", x = 0, y = 0, w = 12, h = 2
      text = join(" ", [
        "**Did last night's background work finish, and did anything fail?** Housekeeping runs its chores once a night; any failed chore turns the number red.",
        "The media job charts stay empty until the first media job reaches Axiom. When a chore or a job fails, read its ERROR line in the logs runbook (`docs/runbooks/logs.md`).",
      ])
    },
    {
      id       = "chores-run", type = "Statistic", name = "Chores run (per night)", x = 0, y = 2, w = 4, h = 4
      question = "Did housekeeping run its chores every night?"
      unit     = "chores"
      extra    = { showChart = true, customUnits = "chores" }
      apl      = <<-APL
        ${local.ds}
        | where ['service.name'] == "housekeeping" and isnotempty(task)
        | summarize chores = count() by bin(_time, 1d)
      APL
    },
    {
      id       = "chores-failed", type = "Statistic", name = "Chores that failed", x = 4, y = 2, w = 4, h = 4
      question = "Did any housekeeping chore fail, in whole or in part?"
      unit     = "chores"
      extra = {
        showChart      = true, customUnits = "chores",
        errorThreshold = "Above", errorThresholdValue = "0",
      }
      apl = <<-APL
        ${local.ds}
        | where ['service.name'] == "housekeeping" and isnotempty(task)
        | summarize failed_chores = countif(severity == "ERROR") by bin(_time, 1d)
      APL
    },
    {
      id       = "media-failed", type = "Statistic", name = "Media jobs that failed (%)", x = 8, y = 2, w = 4, h = 4
      question = "What share of media jobs failed?"
      unit     = "%"
      extra    = { showChart = true, customUnits = "%" }
      apl      = <<-APL
        ${local.ds}
        | where event == "job"
        | summarize failed_pct = round(100.0 * countif(outcome != "ok") / count(), 2) by bin(_time, 1d)
      APL
    },
    {
      id       = "media-per-day", type = "TimeSeries", name = "Media jobs per day by outcome", x = 0, y = 6, w = 6, h = 6
      question = "How many media jobs ran each day, and how did they end?"
      unit     = "jobs"
      apl      = <<-APL
        ${local.ds}
        | where event == "job"
        | summarize jobs = count() by bin(_time, 1d), outcome
      APL
    },
    {
      id       = "media-p95", type = "TimeSeries", name = "p95 time per media job by kind (ms)", x = 6, y = 6, w = 6, h = 6
      question = "How long do the slow media jobs of each kind take?"
      unit     = "ms"
      apl      = <<-APL
        ${local.ds}
        | where event == "job"
        | extend job_kind = strcat(['service.name'], " ", tostring(column_ifexists("job.name", ""))),
            job_ms = tolong(column_ifexists("job.duration_ms", long(null)))
        | summarize p95_ms = percentile(job_ms, 95) by bin(_time, 1d), job_kind
      APL
    },
    {
      id       = "per-chore", type = "Table", name = "Rows deleted per chore (top 15)", x = 0, y = 12, w = 6, h = 7
      question = "What did each chore delete this week, and when did it last run?"
      apl      = <<-APL
        ${local.ds}
        | where ['service.name'] == "housekeeping" and isnotempty(task)
        | summarize runs = count(), failed_runs = countif(severity == "ERROR"),
            rows_deleted = sum(tolong(deleted)), deletions_failed = sum(tolong(failed)), last_run = max(_time)
          by chore = task
        | top 15 by rows_deleted
      APL
    },
    {
      id       = "media-failures", type = "Table", name = "Media job failures by kind and code (top 10)", x = 6, y = 12, w = 6, h = 7
      question = "Which kinds of media job failed, with which error, and were they sent back to the queue?"
      apl      = <<-APL
        ${local.ds}
        | where event == "job" and outcome != "ok"
        | extend job_kind = strcat(['service.name'], " ", tostring(column_ifexists("job.name", "")))
        | summarize failures = count(), sent_back = countif(tobool(column_ifexists("error.retriable", false)))
          by job_kind, outcome, code = tostring(['error.code'])
        | top 10 by failures
      APL
    },
  ]
}

resource "axiom_dashboard" "jobs" {
  uid = "${local.dataset}-jobs"
  dashboard = jsonencode(merge(local.dashboard_defaults, {
    name            = "Jobs (${local.dataset})"
    description     = "Did last night's background work finish, and did anything fail?"
    timeWindowStart = "qr-now-7d"
    against         = "-7d"
    charts = [for c in local.jobs_charts : merge(
      { id = c.id, type = c.type },
      try({ text = c.text }, {}),
      try({ name = c.name, query = { apl = trimspace(c.apl) } }, {}),
      try(c.extra, {}),
    )]
    layout = [for c in local.jobs_charts : { i = c.id, x = c.x, y = c.y, w = c.w, h = c.h }]
  }))
}
