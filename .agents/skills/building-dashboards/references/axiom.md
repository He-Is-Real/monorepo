# Axiom dashboards in OpenTofu

Tool notes for the `building-dashboards` skill. The rules are in `../SKILL.md`; this file says how they
are written for Axiom. How to read logs, and the events and fields, are in `docs/runbooks/logs.md`
and the `writing-logs` skill.

## Where a dashboard lives

- One file for each dashboard: `infra/terraform/live/<env>/axiom/dashboard-<name>.tf`. Shared settings
  (`local.ds`, `local.people`, `local.dashboard_defaults`) are in `main.tf` beside it.
- Dashboards are made by OpenTofu only. A change made in Axiom's editor is undone at the next apply.
  Agents read Axiom and never create, change or delete anything there; the apply runs from `main`.
- When a dashboard is added, removed or renamed, update the table in `docs/runbooks/logs.md`,
  "Dashboards", in the same pull request.

## The shape of a chart

Each dashboard file holds a list of chart objects in a `locals` block and one `axiom_dashboard`
resource that turns the list into Axiom's document. Write each chart as a plain object: the scripts
read these files themselves and do not understand `for`, conditions or functions other than `join`,
`trimspace`, `merge` and `jsonencode`.

```hcl
{
  id       = "failed-share", type = "Statistic", name = "Requests that failed (%)", x = 0, y = 2, w = 3, h = 4
  question = "What share of people's requests failed on our side?"
  unit     = "%"
  extra    = { showChart = true, customUnits = "%", errorThreshold = "Above", errorThresholdValue = "1" }
  apl      = <<-APL
    ${local.ds}
    | where event == "request" and ['rate_limit.group'] != "health"
    | summarize failed_pct = round(100.0 * countif(outcome == "error") / count(), 2) by bin_auto(_time)
  APL
}
```

| Key                | Meaning                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `id`               | unique in the dashboard; the scripts name a chart by it                                    |
| `type`             | Axiom's chart type (below)                                                                 |
| `name`             | the title a reader sees; it carries the unit unless `customUnits` shows it                 |
| `question`         | the question the chart answers; read by the check, not sent to Axiom                       |
| `unit`             | the unit of the chart's value; read by the check, not sent to Axiom; a table leaves it out |
| `x`, `y`, `w`, `h` | the place on a 12-column grid: `x` 0 to 11, `x + w` at most 12; `h` may end in .5          |
| `extra`            | the chart type's own settings, sent to Axiom as written; literals only (below)             |
| `apl`              | the query                                                                                  |
| `text`             | a note's words (Markdown); a note has no `name`, `question`, `unit` or `apl`               |

The resource sends only `id`, `type`, `name`, `query`, `text` and `extra`; Axiom rejects a key it does
not know, so `question` and `unit` stay in the file. The dashboard's `description` is its question
(at most 1,000 characters) and must contain a "?".

## The resource

The scripts check the chart list, so the resource must send exactly that list to Axiom. Write its
`charts` as below, with `try(c.extra, {})` left out when no chart has `extra`; any other expression
(a literal chart, another `merge` argument) is an error in both scripts. `extra` must not set `id`,
`type`, `name`, `text` or `query`, and it is a plain literal object: strings, numbers, `true`,
`false`, `null`, and lists and objects of those. A function call (`merge`, `jsondecode`, `try`), a
condition, a reference or a `${…}` anywhere in it is an error, and so is any value in a chart the
scripts cannot resolve.

```hcl
resource "axiom_dashboard" "site_use" {
  uid = "${local.dataset}-site-use"
  dashboard = jsonencode(merge(local.dashboard_defaults, {
    name        = "How the site is used (${local.dataset})"
    description = "Are more people finding and sharing stories than last week?"
    charts = [for c in local.site_use_charts : merge(
      { id = c.id, type = c.type },
      try({ text = c.text }, {}),
      try({ name = c.name, query = { apl = trimspace(c.apl) } }, {}),
      try(c.extra, {}),
    )]
    layout = [for c in local.site_use_charts : { i = c.id, x = c.x, y = c.y, w = c.w, h = c.h }]
  }))
}
```

## Chart types

Axiom's document format and every chart type's settings are in its JSON Schema,
`https://axiom.co/docs/schemas/dashboard.json`, explained at
`https://axiom.co/docs/restapi/dashboard-json`. Read the type's definition there before using a
setting not listed here.

| For (see "The form of a chart") | `type`                                                             | Settings to use                                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a number with its trend         | `Statistic`                                                        | `showChart = true`, `customUnits`, `errorThreshold` + `errorThresholdValue`, `warningThreshold` + `warningThresholdValue` (thresholds: `Above`, `AboveOrEqual`, `Below`, `BelowOrEqual`; the value is a string) |
| change over time                | `TimeSeries`                                                       | none; the query groups `by bin_auto(_time)` and at most one more field                                                                                                                                          |
| compare categories              | `TopK`, or `Visualize` with `visualization.type = "horizontalBar"` | `Visualize` is not used in this repository yet: build its `visualization` object from the schema, and plan it before relying on it                                                                              |
| how values spread               | `Heatmap`                                                          | `colorScheme`                                                                                                                                                                                                   |
| look one thing up               | `Table`                                                            | the query names every column and ends with `top N by …`                                                                                                                                                         |
| words                           | `Note`                                                             | `text`                                                                                                                                                                                                          |

- `customUnits` shows on a plain number only. Turn a duration into a number in the query first
  (`duration / 1ms`).
- A comparison with the period before is a dashboard setting, not a chart's: `against = "-1d"` or
  `"-7d"` beside `timeWindowStart`.
- `colorScheme` on a `Statistic` paints it one colour whatever its value. Leave it out and set a
  threshold.
- `sections` fold charts under a title (each section's `id` must be a UUID, and a chart joins it with
  `sectionId`). Use a collapsed section for detail a reader opens on purpose; it still counts towards
  the 9 charts.
- `refreshTime` stays `0`. A dashboard queries only while it is open, and every refresh spends query
  time from the plan's monthly allowance.

## Queries (APL)

- Look first (step 2 of the skill). These three show what arrives, how much is noise and which fields
  are filled; keep the window short:

  ```sh
  axiom query "['heisreal-dev'] | summarize events = count() by event, ['service.name'] | order by events desc" --start-time -7d -f json
  axiom query "['heisreal-dev'] | where event == 'request' | summarize requests = count() by ['service.name'], device = tostring(['client.device']), health = ['rate_limit.group'] == 'health'" --start-time -7d -f json
  axiom query "['heisreal-dev'] | where event == 'request' | summarize requests = count(), with_route = countif(isnotempty(['http.route'])), with_time = countif(isnotnull(['http.duration_ms'])), signed_in = countif(isnotempty(['user.id'])) by ['service.name']" --start-time -7d -f json
  ```

- A dotted field name goes in brackets: `['http.status_code']`.
- A query that names a field Axiom has never received fails with "invalid field". Do not hide that
  with `column_ifexists()`: the chart then draws nothing and nobody learns why. Leave the chart out
  until the field arrives.
- Website request events (`['service.name'] == "web"`) carry `http.route` (Next's pattern, such as
  `/stories/[slug]`), `outcome`, `error.type` and `http.duration_ms` from 1 Dec 2026, and never
  `http.status_code`. Older ones, and the few written before their page ended, have no route or
  time and say `ok` without knowing: a share of failures keeps website events only when they have
  a route or a result other than `ok`. Count pages by `http.route`; never group by `http.path`: it
  holds each story's own address.
- Our own test runs reach dev as `['client.device'] == "bot"` with a `HeadlessChrome` user agent, and
  uptime checks as `['rate_limit.group'] == "health"`. Leave both out of headline numbers.
- A share: `round(100.0 * countif(<bad>) / count(), 2)`. A percentile: `percentile(['http.duration_ms'], 95)`
  over the raw events.
- Time charts group `by bin_auto(_time)`. A per-day chart uses `bin(_time, 1d)` and a window of 7 days
  or more.
- A span's `duration` is a time span: `duration / 1ms` gives milliseconds.
- Traces (`heisreal-traces`) hold every environment: a chart over them filters
  `['resource.deployment.environment.name']` to its own (no chart reads traces today; add the
  dataset as a local in `main.tf` when one does).

## Checks

`scripts/check.mjs` and `scripts/run-queries.mjs` read `infra/terraform/live/dev/axiom` by default; pass
another folder as the first argument. `run-queries.mjs --only <text>` runs one dashboard, and
`--window -7d` overrides the dashboard's own window. Then `tofu fmt` the file (`tools/scripts/tf.sh`,
`infra/terraform/AGENTS.md`). The pull request cannot plan this root, so say that the first apply on
`main` is the first time Axiom reads the document.
