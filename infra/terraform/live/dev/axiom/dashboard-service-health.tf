# Dashboard "Service health" (rebuilt from scratch with the building-dashboards skill, Joel
# 30 Nov 2026). Question: is the site answering people, and if not, which service is failing?
# Reader: Joel, or an agent after a deploy. Headline numbers count people only (`local.people`:
# no uptime checks, no tests, no website-to-API calls) and turn amber and red at the lines Joel
# agreed provisionally.
#
# Last 7 days against the 7 days before: dev traffic comes in bursts (10,651 events on 29 Nov, 16
# on 26 Nov), so 24 hours is often empty.
#
# The website's page events are written by its proxy and carry no status or time, so the failure
# share and the p95 headline are the APIs' own. The website shows as its error lines (a number
# beside the failure share) and as its page spans in heisreal-traces, which cannot tell people
# from our tests: those charts say "all callers". No query joins or unions datasets: Axiom's
# dashboards do not run joins, and the definition check reads one dataset per query.
#
# Dashboards are made here only, never in Axiom's own editor: a hand-made one is lost or drifts
# from this file.
locals {
  # The folded "Causes" section (a fixed UUID; the chart's `extra` repeats it, as extra must be
  # literal).
  health_causes_section = "1901fad7-0c0c-47ee-aec3-a4fce4cdeda4"

  health_charts = [
    {
      id = "about", type = "Note", x = 0, y = 0, w = 12, h = 2
      text = join(" ", [
        "**Is the site answering people, and if not, which service is failing?** Headline numbers count people only (no uptime checks, none of our tests) and are the APIs' own: the website's page events record no failure or time, so its failures show as **Website error lines**. Amber and red: failed 0.2% / 1%, p95 500 / 1,500 ms, refused 1% / 5%.",
        "When a number is red, start from **What failed**, then the logs runbook (`docs/runbooks/logs.md`).",
      ])
    },
    {
      id       = "failed-share", type = "Statistic", name = "API requests that failed (%)", x = 0, y = 2, w = 3, h = 4
      question = "What share of people's API requests failed on our side?"
      unit     = "%"
      extra = {
        showChart        = true, customUnits = "%",
        warningThreshold = "Above", warningThresholdValue = "0.2",
        errorThreshold   = "Above", errorThresholdValue = "1",
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] != "web" and ${local.people}
        | summarize failed_pct = round(100.0 * countif(outcome == "error") / count(), 2) by bin_auto(_time)
      APL
    },
    {
      id       = "web-errors", type = "Statistic", name = "Website error lines", x = 3, y = 2, w = 2, h = 4
      question = "Did the website fail to show pages (its failures never reach a request event)?"
      unit     = "error lines"
      extra    = { showChart = true, customUnits = "error lines" }
      apl      = <<-APL
        ${local.ds}
        | where ['service.name'] == "web" and severity == "ERROR"
        | summarize error_lines = count() by bin_auto(_time)
      APL
    },
    {
      id       = "p95", type = "Statistic", name = "p95 time, API requests (ms)", x = 5, y = 2, w = 3, h = 4
      question = "How long do the slowest 5% of people's API requests take?"
      unit     = "ms"
      extra = {
        showChart        = true, customUnits = "ms",
        warningThreshold = "Above", warningThresholdValue = "500",
        errorThreshold   = "Above", errorThresholdValue = "1500",
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] != "web" and outcome == "ok" and ${local.people}
        | summarize p95_ms = percentile(['http.duration_ms'], 95) by bin_auto(_time)
      APL
    },
    {
      id       = "refused-share", type = "Statistic", name = "Requests refused by a rate limit (%)", x = 8, y = 2, w = 2, h = 4
      question = "Are our rate limits turning real people away?"
      unit     = "%"
      extra = {
        showChart        = true, customUnits = "%",
        warningThreshold = "Above", warningThresholdValue = "1",
        errorThreshold   = "Above", errorThresholdValue = "5",
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and ${local.people}
        | summarize refused_pct = round(100.0 * countif(outcome == "rate_limited") / count(), 2) by bin_auto(_time)
      APL
    },
    {
      id       = "people-requests", type = "Statistic", name = "Requests from people", x = 10, y = 2, w = 2, h = 4
      question = "Is anyone using the site, and is that normal for this week?"
      unit     = "requests"
      extra    = { showChart = true, customUnits = "requests" }
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and ${local.people}
        | summarize requests = count() by bin_auto(_time)
      APL
    },
    {
      id       = "p95-by-service", type = "TimeSeries", name = "p95 time by service, all callers (ms)", x = 0, y = 6, w = 12, h = 6
      question = "Which service is slow, website pages included, and since when?"
      unit     = "ms"
      apl      = <<-APL
        ${local.traces_ds}
        | where ['resource.deployment.environment.name'] == "${local.traces_env}"
            and kind == "server" and name matches regex "^(RSC )?[A-Z]+ /"
        | summarize p95_ms = round(percentile(duration / 1ms, 95), 0) by bin_auto(_time), service = ['service.name']
      APL
    },
    {
      id       = "what-failed", type = "Table", name = "What failed (all callers, top 10)", x = 0, y = 12, w = 12, h = 5
      question = "Which service, route or chore failed most, with what result, and since when?"
      apl      = <<-APL
        ${local.ds}
        | where severity == "ERROR" or (event == "request" and outcome == "error")
        | extend what = case(
            isnotempty(['http.route']), strcat(['http.method'], " ", ['http.route']),
            isnotempty(task), strcat("chore: ", task),
            isnotempty(event), event,
            "error line")
        | summarize failures = count(), health_checks = countif(['rate_limit.group'] == "health"),
            first_seen = min(_time), last_seen = max(_time)
          by service = ['service.name'], what, result = coalesce(outcome, "error")
        | top 10 by failures
      APL
    },
    {
      id       = "slowest", type = "Table", name = "Slowest requests (all callers, top 10)", x = 0, y = 17, w = 12, h = 7
      question = "Which single requests should I open to see why they were slow?"
      apl      = <<-APL
        ${local.traces_ds}
        | where ['resource.deployment.environment.name'] == "${local.traces_env}"
            and kind == "server" and name matches regex "^(RSC )?[A-Z]+ /"
        | top 10 by duration
        | project at = _time, service = ['service.name'], route = replace_regex("^RSC ", "", name),
            time_ms = round(duration / 1ms, 1), trace_id
      APL
    },
    {
      id       = "cold-vs-warm", type = "Table", name = "Cold starts: cold against warm time (ms)", x = 0, y = 24, w = 12, h = 5
      question = "Is a slow first request after a pause what people are feeling?"
      extra    = { sectionId = "1901fad7-0c0c-47ee-aec3-a4fce4cdeda4" }
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and isnotnull(['http.duration_ms']) and ['rate_limit.group'] != "health"
        | summarize cold_starts = countif(['process.cold_start'] == true),
            cold_p50_ms = percentileif(['http.duration_ms'], 50, ['process.cold_start'] == true),
            warm_p50_ms = percentileif(['http.duration_ms'], 50, ['process.cold_start'] == false),
            warm_p95_ms = percentileif(['http.duration_ms'], 95, ['process.cold_start'] == false)
          by service = ['service.name']
        | top 5 by cold_starts
      APL
    },
  ]
}

resource "axiom_dashboard" "service_health" {
  uid = "${local.dataset}-service-health"
  dashboard = jsonencode(merge(local.dashboard_defaults, {
    name            = "Service health (${local.dataset})"
    description     = "Is the site answering people, and if not, which service is failing?"
    timeWindowStart = "qr-now-7d"
    against         = "-7d"
    sections        = [{ id = local.health_causes_section, title = "Causes", defaultCollapsed = true }]
    charts = [for c in local.health_charts : merge(
      { id = c.id, type = c.type },
      try({ text = c.text }, {}),
      try({ name = c.name, query = { apl = trimspace(c.apl) } }, {}),
      try(c.extra, {}),
    )]
    layout = [for c in local.health_charts : { i = c.id, x = c.x, y = c.y, w = c.w, h = c.h }]
  }))
}
