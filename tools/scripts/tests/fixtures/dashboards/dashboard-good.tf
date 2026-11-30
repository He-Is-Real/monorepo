locals {
  only_requests = <<-APL
    | where event == "request"
  APL

  good_charts = [
    {
      id   = "about", type = "Note", x = 0, y = 0, w = 12, h = 2
      text = join(" ", ["Is the site answering people?", "If a number is red, open the logs runbook."])
    },
    {
      id       = "failed", type = "Statistic", name = "Requests that failed (%)", x = 0, y = 2, w = 6, h = 4
      question = "What share of requests failed on our side?"
      unit     = "%"
      extra    = { showChart = true, customUnits = "%", errorThreshold = "Above", errorThresholdValue = "1" }
      apl      = <<-APL
        ${local.ds}
        ${trimspace(local.only_requests)}
        | summarize failed_pct = round(100.0 * countif(outcome == "error") / count(), 2) by bin_auto(_time)
      APL
    },
    {
      id       = "people", type = "Statistic", name = "Signed-in people", x = 6, y = 2, w = 6, h = 4
      question = "How many different signed-in people used the site?"
      unit     = "people"
      extra    = { showChart = true }
      apl      = <<-APL
        ${local.ds}
        | summarize dcount(['user.id']) by bin_auto(_time)
      APL
    },
    {
      id       = "most-active-accounts", type = "Table", name = "Most active accounts", x = 0, y = 6, w = 12, h = 6
      question = "Which accounts used the site most?"
      apl      = <<-APL
        ${local.ds}
        | where isnotempty(['user.id'])
        | summarize requests = count() by account = ['user.id']
        | top 20 by requests
      APL
    },
  ]
}

resource "axiom_dashboard" "good" {
  uid = "${local.dataset}-good"
  dashboard = jsonencode(merge(local.dashboard_defaults, {
    name        = "Good (${local.dataset})"
    description = "Is the site answering people?"
    charts = [for c in local.good_charts : merge(
      { id = c.id, type = c.type },
      try({ text = c.text }, {}),
      try({ name = c.name, query = { apl = trimspace(c.apl) } }, {}),
      try(c.extra, {}),
    )]
    layout = [for c in local.good_charts : { i = c.id, x = c.x, y = c.y, w = c.w, h = c.h }]
  }))
}
