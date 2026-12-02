# Dashboard "How the site is used" (rebuilt from scratch with the building-dashboards skill,
# Joel 30 Nov 2026). Question: who is using the site, on what, and are they finding stories?
# Reader: Joel, weekly. Last 7 days against the 7 days before. Every number counts people only
# (`local.people`): none of our tests, no uptime checks.
#
# What it may show (LG-8, LG-14d): counts of people (dcount of the account id), device, browser,
# theme and search term; never one story, account or address. The accounts and addresses tables
# (DASH-2) are on their own dashboard, dashboard-accounts.tf: this one is at its 9 charts.
# New accounts (DASH-3) count the requests that made an account (`action` account.create, written
# by api-user's sign-in when it creates the person's row). Signed-in against anonymous page
# requests (DASH-3, LGG-1 A) split the "people" line of the `who` chart by `user.signed_in`, which
# the website's proxy writes from Clerk's `__client_uat` cookie (present and not 0). It is a hint
# and runs slightly high: a session that ended while the browser was closed still counts as
# signed in until Clerk's script runs again. Page events from before the flag (deployed 2 Dec 2026)
# show as "people, not known". The chart is split rather than added: the dashboard is at its 9
# charts. Signed-in people per day come from the APIs' request events. Searches that found nothing
# are left out: `search.result_count` has never arrived.
#
# "Page requests", not page views: the website's proxy writes one event per GET, and nothing a
# chart may read tells a prefetch from a page someone opened (exact views wait for Joel's answer on
# signed-in page events). Pages are counted by kind (LG-14d): Next's route pattern, `http.route`,
# which the website's page events carry from 1 Dec 2026 (#370), so every story page is the one kind
# `/stories/[slug]`. Never `http.path`: it holds each story's own address.
#
# Dashboards are made here only, never in Axiom's own editor: a hand-made one is lost or drifts
# from this file.
locals {
  site_use_charts = [
    {
      id = "about", type = "Note", x = 0, y = 0, w = 12, h = 2
      text = join(" ", [
        "**Who is using the site, on what, and are they finding stories?** People only: our tests and uptime checks are left out (the line shows how much they are).",
        "Page requests are GETs to the website, prefetches included; pages are counted by kind (every story page is one kind, `/stories/[slug]`), and no chart shows a story or an address. Accounts and addresses appear only on the **Most active accounts and addresses** dashboard. How to read further: `docs/runbooks/logs.md`.",
        "**Signed in** on the traffic chart is a hint from Clerk's sign-in cookie and runs slightly high: a session that ended while the browser was closed still counts until the page loads Clerk again.",
      ])
    },
    {
      id       = "page-requests", type = "Statistic", name = "Page requests by people", x = 0, y = 2, w = 3, h = 4
      question = "How many pages do real visitors ask for each day?"
      unit     = "page requests"
      extra    = { showChart = true, customUnits = "page requests" }
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] == "web" and ['http.method'] == "GET" and ${local.people}
        | summarize page_requests = count() by bin(_time, 1d)
      APL
    },
    {
      id       = "signed-in", type = "Statistic", name = "Signed-in people", x = 3, y = 2, w = 3, h = 4
      question = "How many different accounts used the site each day?"
      unit     = "people"
      extra    = { showChart = true, customUnits = "people" }
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and isnotempty(['user.id']) and ${local.people}
        | summarize people = dcount(['user.id']) by bin(_time, 1d)
      APL
    },
    {
      id       = "new-accounts", type = "Statistic", name = "New accounts", x = 6, y = 2, w = 3, h = 4
      question = "How many people made an account this week, against the week before?"
      unit     = "accounts"
      extra    = { showChart = true, customUnits = "accounts" }
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and action == "account.create" and ${local.people}
        | summarize accounts = count() by bin(_time, 1d)
      APL
    },
    {
      id       = "searches", type = "Statistic", name = "Searches by people", x = 9, y = 2, w = 3, h = 4
      question = "How much do people search for stories?"
      unit     = "searches"
      extra    = { showChart = true, customUnits = "searches" }
      apl      = <<-APL
        ${local.ds}
        | where event == "search" and ${local.people}
        | summarize searches = count() by bin(_time, 1d)
      APL
    },
    {
      id       = "who", type = "TimeSeries", name = "Page requests: signed in, anonymous, tests and bots", x = 0, y = 6, w = 4, h = 6
      question = "How much of the website's traffic is signed-in people, anonymous people, or our own tests and other bots?"
      unit     = "page requests"
      apl      = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] == "web" and ['http.method'] == "GET" and ['rate_limit.group'] != "health"
        | extend who = case(
            ${local.people} and tostring(['user.signed_in']) == "true", "people signed in (a hint, runs slightly high)",
            ${local.people} and tostring(['user.signed_in']) == "false", "people anonymous",
            ${local.people}, "people, not known (before the flag)",
            tostring(['client.device']) == "bot" or tostring(['client.browser']) == "Chrome 141", "tests and bots",
            "no browser (previews, scripts)")
        | summarize page_requests = count() by bin_auto(_time), who
      APL
    },
    {
      id       = "pages-by-kind", type = "Visualize", name = "Page requests by kind of page (top 12)", x = 4, y = 6, w = 4, h = 6
      question = "Which kinds of page do people ask for: home, browsing, a story, sharing?"
      unit     = "page requests"
      extra = {
        visualization = {
          version  = 1
          type     = "horizontalBar"
          bindings = { category = { name = "page_kind", type = "string" }, value = { name = "page_requests", type = "integer" } }
          settings = {
            aggregation = "sum", categoryLimit = 12,
            yAxis       = { scale = "linear", range = "includeZero" }, legend = { position = "none" }
          }
        }
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] == "web" and ['http.method'] == "GET"
            and isnotempty(['http.route']) and ${local.people}
        | summarize page_requests = count() by page_kind = ['http.route']
        | top 12 by page_requests
      APL
    },
    {
      id       = "devices", type = "Visualize", name = "Page requests by device and browser (top 8)", x = 8, y = 6, w = 4, h = 6
      question = "What do people open the site with?"
      unit     = "page requests"
      extra = {
        visualization = {
          version  = 1
          type     = "horizontalBar"
          bindings = { category = { name = "device_browser", type = "string" }, value = { name = "page_requests", type = "integer" } }
          settings = {
            aggregation = "sum", categoryLimit = 12,
            yAxis       = { scale = "linear", range = "includeZero" }, legend = { position = "none" }
          }
        }
      }
      apl = <<-APL
        ${local.ds}
        | where event == "request" and ['service.name'] == "web" and ['http.method'] == "GET" and ${local.people}
        | extend browser = replace_regex(@" [0-9]+$", "", tostring(['client.browser']))
        | summarize page_requests = count()
          by device_browser = strcat(tostring(['client.device']), " · ", iff(isempty(browser), "unknown", browser))
        | top 8 by page_requests
      APL
    },
    {
      id       = "terms", type = "Table", name = "Top search terms (top 15)", x = 0, y = 12, w = 6, h = 7
      question = "What words are people searching for?"
      apl      = <<-APL
        ${local.ds}
        | where event == "search" and ${local.people}
        | extend term = tolower(trim_space(tostring(['search.q'])))
        | where isnotempty(term)
        | summarize searches = count() by term
        | top 15 by searches
      APL
    },
    {
      id       = "themes", type = "Table", name = "Popular themes searched for (top 10)", x = 6, y = 12, w = 6, h = 7
      question = "Which themes do people filter stories by?"
      apl      = <<-APL
        ${local.ds}
        | where event == "search" and ${local.people}
        | extend theme = ['search.tags']
        | mv-expand theme
        | where isnotempty(theme)
        | summarize searches = count() by theme_id = tostring(theme)
        | top 10 by searches
      APL
    },
  ]
}

resource "axiom_dashboard" "site_use" {
  uid = "${local.dataset}-site-use"
  dashboard = jsonencode(merge(local.dashboard_defaults, {
    name            = "How the site is used (${local.dataset})"
    description     = "Who is using the site, on what, and are they finding stories?"
    timeWindowStart = "qr-now-7d"
    against         = "-7d"
    charts = [for c in local.site_use_charts : merge(
      { id = c.id, type = c.type },
      try({ text = c.text }, {}),
      try({ name = c.name, query = { apl = trimspace(c.apl) } }, {}),
      try(c.extra, {}),
    )]
    layout = [for c in local.site_use_charts : { i = c.id, x = c.x, y = c.y, w = c.w, h = c.h }]
  }))
}
