# Dashboard "Jobs" (rebuilt from scratch with the building-dashboards skill, Joel 30 Nov 2026).
# Question: did last night's background work finish, and did anything fail? Housekeeping only for
# now (Joel, provisional): no `job` event and no media-worker line has reached Axiom in 30
# days. The media charts (jobs per day by outcome, jobs that failed (%), p95 time per job by kind,
# failures by code) come back when job events arrive.
#
# Housekeeping writes one line per chore per run (`task`), at ERROR when the chore failed or some
# of its deletions did (apps/housekeeping/src/app/tasks.ts). Red above 0 failed chores (provisional).
#
# Dashboards are made here only, never in Axiom's own editor: a hand-made one is lost or drifts
# from this file.
locals {
  jobs_charts = [
    {
      id = "about", type = "Note", x = 0, y = 0, w = 12, h = 2
      text = join(" ", [
        "**Did last night's background work finish, and did anything fail?** Housekeeping runs its chores once a night; any failed chore turns the number red.",
        "Media jobs are not shown: none has reached Axiom yet. When a chore fails, read its ERROR line in the logs runbook (`docs/runbooks/logs.md`).",
      ])
    },
    {
      id       = "chores-run", type = "Statistic", name = "Chores run (per night)", x = 0, y = 2, w = 6, h = 4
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
      id       = "chores-failed", type = "Statistic", name = "Chores that failed", x = 6, y = 2, w = 6, h = 4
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
      id       = "per-chore", type = "Table", name = "Rows deleted per chore (top 15)", x = 0, y = 6, w = 12, h = 7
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
