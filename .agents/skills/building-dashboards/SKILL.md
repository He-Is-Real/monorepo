---
name: building-dashboards
description: >
  How to design, build, change and review a dashboard in this repository, whatever draws it: an Axiom
  dashboard defined in OpenTofu, or a stats or admin page in the website. Covers choosing the reader
  and the one question a dashboard answers, looking at the data that really arrives, choosing measures
  (rate, errors, duration; shares, not raw counts), units and comparisons, the form of each chart,
  layout, which fields a chart may show (never one story or address; accounts and IP addresses in two
  named tables only), and
  the two scripts that check a definition and run every query against real data. Use before adding or
  changing any chart, stat tile, KPI row, dashboard or stats query, and when asked why a dashboard is
  empty, unclear or unhelpful.
  Triggers: dashboard, chart, graph, stat, statistic, KPI, metrics page, analytics, admin stats, site
  use, service health, APL, axiom_dashboard, dashboard-*.tf.
---

# Building dashboards

A dashboard answers one question for one reader at a glance. You cannot see what you build: you write
a definition, and a definition that looks right can draw an empty chart, one bar or a flat line. So
every step below ends in something you can check, and the last steps look at what the reader will see.

Contents: Steps · Measures · Numbers need context · The form of a chart · Layout · What a chart may
show · Tool notes · Before you finish.

The research behind these rules, and the dashboards the owner has agreed, are in
`../project/context/research/building-dashboards.html`.

## Steps

1. Name the reader, the moment and the question. Write one sentence: "Joel, each morning: is the site
   answering people, and if not, where is it failing?" Then write what the reader does when the answer
   is bad. If nothing follows from a bad answer, do not build the dashboard.
2. Look at the data before choosing charts. Run queries that show which events arrive, how many, which
   fields are filled and how much of the volume is noise (health checks, bots, our own tests). Chart
   only fields that arrive today. A chart over a field nobody writes yet is an empty box; leave it out
   and report the missing field instead.
3. List the questions the dashboard answers, the most important first, one chart for each. Every chart
   records its question as a full sentence ending in "?". A chart with no question is cut. Two charts
   with the same question become one.
4. Choose the measure, unit and comparison for each question ("Measures", "Numbers need context").
5. Choose the form of each chart ("The form of a chart") and place it ("Layout").
6. Write the definition in the tool's own format (see "Tool notes").
7. Run the definition check. Fix every error; fix each warning or say in the pull request why it stays.
8. Run every query against real data, with the script. Fix each chart that fails, is empty, shows one
   point or has a column that is empty in every row. An all-zero chart is right only for a count of
   failures.
9. Look at the result as the reader. Open the dashboard, or a screenshot of it, at the default time
   window. Read only the titles and the headline numbers: the dashboard's question must be answered
   without scrolling. Say in the pull request what you looked at.
10. When you change a dashboard, remove what the change makes unused: the chart, its query, its text in
    the runbook.

## Measures

- For a service, show what people feel first: how many requests (rate), what share failed (errors) and
  how long they took (duration). Add how full a limited thing is (saturation) where a limit exists:
  rate-limit refusals, queue length, job backlog. Causes (database time, cold starts, versions) come
  below the symptoms, or on their own dashboard.
- For site use, count what people did (searches, submissions, sign-ins) and how many different people
  did it, per day or week.
- Show a share when volume changes: "requests that failed (%)", not "failed requests". 41 failures
  mean one thing in 400 requests and another in 40,000.
- Keep noise out of headline numbers. Health checks, bots and our own test runs are not people. Filter
  them out of every headline number, and show them once in their own chart if their size matters.
- Aggregate honestly. Compute a percentile or a share from the raw events of the whole window. Do not
  average percentiles or percentages from smaller groups: the result is a number that describes
  nothing.
- Measure failed requests' time apart from successful ones: a fast error makes the overall time look
  better.
- Use the 95th percentile for "how slow for the unlucky", with the median beside it. An average hides
  the slow tail.

## Numbers need context

A number alone says nothing. Each headline number has all three:

1. Its unit, shown in the title or beside the number: "p95 time (ms)", "Requests that failed (%)".
2. A comparison: the same measure over the period before, or a threshold that says "this is bad".
3. Its trend: a small line of the same measure over the window.

Use colour only for a state. A number turns red when it crosses its threshold. A number that is always
red, or blue for no reason, teaches the reader to ignore colour. Do not rely on red against green
alone; the threshold also changes the number's label or icon where the tool allows.

## The form of a chart

Choose by what the reader compares. One default each; the last column is when to pick otherwise.

| The reader wants                        | Use                              | Otherwise                                   |
| --------------------------------------- | -------------------------------- | ------------------------------------------- |
| one current value                       | a number with its trend line     |                                             |
| change over time                        | a line chart, at most 8 lines    | more than 8 groups: the top 5 and "other"   |
| to compare categories (routes, devices) | a horizontal bar chart, sorted   | more than 12 categories: a table, top N     |
| parts of a whole                        | a sorted bar chart of shares     | a pie only for 2 or 3 parts                 |
| how values spread (request times)       | a heatmap or percentile lines    |                                             |
| to look one thing up                    | a table, sorted, at most 25 rows | more rows: add a filter, not a longer table |

One table is exempt from the 25 rows: `every-endpoint` on Service health, one row for each API
route (DASH-5; `UNLIMITED_TABLES` in `scripts/check.mjs`). No other table may be.

- A line means change over time. Do not join categories with a line.
- A bar's axis starts at zero. A line's axis may start elsewhere when the change is the point.
- A chart that would show one bar, one slice or one point is a number. Make it a number.
- A table column is named with its unit (`p95_ms`, `failed_pct`) and the table ends with "top N".
- Use the same form for the same kind of thing across dashboards. A different form signals a
  difference; do not create one by accident.

## Layout

- At most 9 charts on a dashboard, with at most 2 notes. More questions than that means two readers
  or two moments: split the dashboard.
- Order from general to specific: headline numbers in the top row, trends below them, tables last.
  The top-left place holds the number that answers the dashboard's question.
- Stay inside the grid, overlap nothing and leave no empty stretch in a row. Widen a chart to fill
  the row.
- Charts that are compared sit side by side with the same time axis.
- The first note says, in two or three sentences: the question, what counts as bad, and what to do or
  where to look next. Link to the runbook, not to an explanation of each chart.
- The default time window is the shortest one in which the charts have enough points: 24 hours for a
  busy service, 7 days for anything counted per day.

## What a chart may show

Stats group by route, service, outcome, action, day, device type, browser, theme, search term,
kind of page and whether a page event looked signed in (`user.signed_in`, a yes/no hint; LGG-1). These rules are checked by the definition check.

- A query reads only fields on the allowed list in `scripts/check.mjs` (`ALLOWED`: the grouping
  fields above, plus time, durations, sizes, counts and the trace id), or columns it made itself.
  This holds in every operator: `where`, `extend`, `summarize … by`, `project`, `top`, `order`,
  `arg_max` and the rest. A column the query makes never takes the name of a field (`extend kind =
…` is refused; name it `job_kind`). Any other field is an error, even in a `where`.
- No chart reads a field that points at one story, one address (an IP, except in the two tables
  below, or a full page address that holds a story's slug), one visit or one token, a text field (a body, title, transcript or
  message) or a keyed hash. Count pages by kind (home, browse, a story page), by the route pattern.
  The reason: testimonies are sensitive personal data, and a "most read" list sits next to the
  engagement numbers the site promises not to have.
- A chart may count people (`dcount` of the account id) without showing them.
- Two tables may name accounts (`user.id`, `user.email`, `user.role`) and IP addresses (`client.ip`):
  `most-active-accounts` and `most-active-ips`, once each across all dashboards (`NAMING_TABLES` in
  `scripts/check.mjs`). No other chart lists, groups or filters by them; the owner's exception to
  "never by address" (DASH-2).
- Who searched is never shown: search events carry only keyed hashes of the searcher
  (`user.id_hash`, `user.email_hash`), and no chart reads them, the two naming tables included.
- A table or log stream never shows raw events: they carry story ids, addresses and hashes. It
  aggregates (`summarize`), or projects named fields from the short list in `scripts/check.mjs`
  (`PROJECTABLE`: time, trace, kind of request or job, outcome, duration). No `*`, `project-away`,
  `project-keep`, `join`, `union` or `lookup`.
- A trace id or request reference is a random id, not a person; a table may list it so a reader can
  open one request.

A new field, or a new kind of grouping not in the first sentence, needs the owner's answer first.

The definition check catches honest mistakes, not a determined author: a query can be written to
slip past it. Review is still the privacy gate, so every new query pattern (a new operator, join,
union or way of reading a field) needs a reviewer's look, not only a passing check.

## Tool notes

- Axiom dashboards in OpenTofu (`infra/terraform/live/<env>/axiom/dashboard-*.tf`): read
  `references/axiom.md` in this folder.
- Stats and admin pages in the website: read `references/web-app.md` in this folder.

## Before you finish

Run both, and put their last lines in the pull request:

```sh
node .agents/skills/building-dashboards/scripts/check.mjs          # the definition: questions, units, layout, fields
node .agents/skills/building-dashboards/scripts/run-queries.mjs    # the data: every query, once, against Axiom
```

`check.mjs` exits 1 on any error; CI runs it on every pull request. `run-queries.mjs` exits 1 when a chart fails or is empty; it needs
the `axiom` command signed in and spends query time, so run it when a dashboard changes. Their tests:
`node --test tools/scripts/tests/building-dashboards.test.mjs`. Then do step 9.
