# Dashboard "Service health" (rebuilt from scratch with the building-dashboards skill, Joel
# 30 Nov 2026). Question: is the site answering people, and if not, which service is failing?
# Reader: Joel, or an agent after a deploy. Headline numbers count people only (`local.people`:
# no uptime checks, no tests, no website-to-API calls) and turn amber and red at the lines Joel
# agreed (DASH-5 a to c).
#
# "Every API endpoint" (DASH-5) lists each API route people or callers used in the window, one
# row each: the one table exempt from the 25-row limit (UNLIMITED_TABLES in the skill's
# check.mjs). Successful requests' p95 apart for a cold start, warm, and a memory-cache read
# (`cache.hit`, which only api-public-read writes: other services show a dash), and the cache hit
# rate. Its lines: warm and cache read amber 500 ms, red 1,500 ms; cold start amber 3,000 ms, red
# 8,000 ms, except `GET /v1/site-videos/:key`, red at 4,000 ms because the website gives up on it
# after 5 s (apps/web/src/lib/site-videos.ts). The website waits 10 s for api-public-read's other
# routes and the browser 30 s for api-user, both above 8 s. A table cannot colour a cell, so the
# `over_line` column names each line crossed.
#
# Last 7 days against the 7 days before: dev traffic comes in bursts (10,651 events on 29 Nov, 16
# on 26 Nov), so 24 hours is often empty.
#
# The website's page events carry Next's route pattern, the page's result (`outcome`) and its time
# (`http.duration_ms`) from 1 Dec 2026 (#370), but no `http.status_code`. So the failure share and
# both p95 charts read the website and the APIs from the same request events. Website events
# written before that, or before their page ended, say "ok" without knowing the page's result: the
# failure share leaves them out (a website event counts only with a route or a result other than
# ok), and they have no time, so a percentile skips them. "Website error lines" is gone: a
# website failure now sets `outcome` "error" on its page event, and "What failed" lists every
# ERROR line by service. No query joins or unions datasets: Axiom's dashboards do not run joins,
# and the definition check reads one dataset per query.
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
        "**Is the site answering people, and if not, which service is failing?** Headline numbers count people only (no uptime checks, none of our tests) and cover website pages and the APIs together. Amber and red: failed 0.2% / 1%, p95 500 / 1,500 ms, refused 1% / 5%.",
        "When a number is red, start from **What failed**, then **Every API endpoint** (its last column names the lines a route crossed), then the logs runbook (`docs/runbooks/logs.md`).",
      ])
    },
    {
      id       = "failed-share", type = "Statistic", name = "Requests that failed, pages and APIs (%)", x = 0, y = 2, w = 3, h = 4
      question = "What share of people's requests, website pages and APIs, failed on our side?"
      unit     = "%"
      extra = {
        showChart        = true, customUnits = "%",
        warningThreshold = "Above", warningThresholdValue = "0.2",
        errorThreshold   = "Above", errorThresholdValue = "1",
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and ${local.people}
            and (['service.name'] != "web" or isnotempty(['http.route']) or outcome != "ok")
        | summarize failed_pct = round(100.0 * countif(outcome == "error") / count(), 2) by bin_auto(_time)
      APL
    },
    {
      id       = "p95", type = "Statistic", name = "p95 time, pages and APIs (ms)", x = 3, y = 2, w = 3, h = 4
      question = "How long do the slowest 5% of people's successful requests, website pages and APIs, take?"
      unit     = "ms"
      extra = {
        showChart        = true, customUnits = "ms",
        warningThreshold = "Above", warningThresholdValue = "500",
        errorThreshold   = "Above", errorThresholdValue = "1500",
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and outcome == "ok" and isnotnull(['http.duration_ms']) and ${local.people}
        | summarize p95_ms = percentile(['http.duration_ms'], 95) by bin_auto(_time)
      APL
    },
    {
      id       = "refused-share", type = "Statistic", name = "Requests refused by a rate limit (%)", x = 6, y = 2, w = 3, h = 4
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
      id       = "people-requests", type = "Statistic", name = "Requests from people", x = 9, y = 2, w = 3, h = 4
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
      id       = "p95-by-service", type = "TimeSeries", name = "p95 time by service, successful, all callers (ms)", x = 0, y = 6, w = 12, h = 6
      question = "Which service is slow, the website's pages included, and since when?"
      unit     = "ms"
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and outcome == "ok" and isnotnull(['http.duration_ms'])
            and ['rate_limit.group'] != "health"
        | summarize p95_ms = round(percentile(['http.duration_ms'], 95), 0) by bin_auto(_time), service = ['service.name']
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
      id       = "every-endpoint", type = "Table", name = "Every API endpoint: p95 cold, warm, cache read (ms)", x = 0, y = 17, w = 12, h = 12
      question = "Which API endpoint is slow, and is it slow on a cold start, when warm, or reading from memory?"
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] startswith "api-" and isnotempty(['http.route'])
            and ['rate_limit.group'] != "health"
        | extend cold = ['process.cold_start'] == true, cache_read = ['cache.hit'] == true
        | summarize requests = count(), cold_starts = countif(cold),
            cold_p95 = percentileif(['http.duration_ms'], 95, outcome == "ok" and cold),
            warm_p95 = percentileif(['http.duration_ms'], 95, outcome == "ok" and not(cold) and not(cache_read)),
            cache_p95 = percentileif(['http.duration_ms'], 95, outcome == "ok" and not(cold) and cache_read),
            cache_reads = countif(cache_read)
          by service = ['service.name'], endpoint = strcat(['http.method'], " ", ['http.route'])
        | extend memory_cache = service == "api-public-read",
            cold_red_ms = iff(endpoint == "GET /v1/site-videos/:key", 4000, 8000)
        | extend over_line = trim_end(" ", strcat(
            case(coalesce(todouble(cold_p95), 0.0) > cold_red_ms, "cold red ", coalesce(todouble(cold_p95), 0.0) > 3000, "cold amber ", ""),
            case(coalesce(todouble(warm_p95), 0.0) > 1500, "warm red ", coalesce(todouble(warm_p95), 0.0) > 500, "warm amber ", ""),
            case(coalesce(todouble(cache_p95), 0.0) > 1500, "cache red", coalesce(todouble(cache_p95), 0.0) > 500, "cache amber", "")))
        | order by service asc, requests desc
        | project service, endpoint, requests, cold_starts,
            cold_p95_ms = iff(isnull(cold_p95), "—", tostring(round(cold_p95, 0))),
            warm_p95_ms = iff(isnull(warm_p95), "—", tostring(round(warm_p95, 0))),
            cache_p95_ms = iff(not(memory_cache) or isnull(cache_p95), "—", tostring(round(cache_p95, 0))),
            cache_hit_pct = iff(memory_cache, tostring(round(100.0 * cache_reads / requests, 1)), "—"),
            over_line
      APL
    },
    {
      id       = "cold-vs-warm", type = "Table", name = "Cold starts: cold against warm time (ms)", x = 0, y = 29, w = 12, h = 5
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
