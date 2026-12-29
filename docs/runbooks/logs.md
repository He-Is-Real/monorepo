# Logs runbook

How to find things in our logs: a request from its reference, a person's visit, errors, slow calls,
media jobs and search counts. The rules for writing logs are in the writing-logs skill
(`.agents/skills/writing-logs/SKILL.md`) and AGENTS.md "Logging"; the decisions are in
`../project/context/research/logging.html`.

## Contents

- How agents read logs
- The events
- Reading with gcloud
- Dashboards
- Counts (stats)
- Local runs

**Where logs are.** Every service writes one JSON line per event to stdout; Cloud Run hands it to
Cloud Logging, London bucket, kept 30 days, everything kept (no sampling). The media worker
runs off Google and sends its own lines there as the `media-worker` account (log name
`media-worker`). Every service and the media worker also send each line, unchanged, to **Axiom**
(free plan): dataset `heisreal-dev`, edge deployment EU Central 1 (Frankfurt), kept 30 days. Cloud Run
also writes its own line per request (status, latency, IP, browser), only in Google, except for
addresses that can carry a search, which a log filter drops: Stories and Moderation with `q` or `theme`;
Block list with any query, so also a plain `?ip=` link and Next's own `?_rsc=` page loads; and a sign-in
or agreement step that returns to one of those three pages with any query, a sort alone included (for
Block list, only old links do).

**Read in Axiom first.** Open Axiom → Query, dataset `heisreal-dev`, and filter in APL:

```kusto
['heisreal-dev'] | where ref == "0199c3e2-7b4a-7c3e-9f00-1a2b3c4d5e6f"
['heisreal-dev'] | where outcome == "error" | sort by _time desc
['heisreal-dev'] | where ['service.name'] == "api-user" and ['http.route'] == "/v1/me"
```

Nested fields are flattened with dots (`['http.status_code']`, `['user.id']`). Use `gcloud logging
read` (below) for Cloud Run's own request lines, for anything older than Axiom has, or when Axiom
is down. A service whose Axiom token is missing writes `Logs go to stdout only, not to Axiom` at
start-up; one that can't reach Axiom writes `Couldn't send log lines to Axiom` (at most once a
minute, with `dropped_count`); both lines are in Google only.

## How agents read logs

Agents read Axiom through the **Axiom MCP** server (tool `queryDataset`, APL; `getDatasetFields`
lists the real field names) or the **Axiom CLI** (`axiom query`). Both are set up once per
developer machine, outside the repo ([tooling-and-accounts.md](../tooling-and-accounts.md), "Axiom");
`mise.toml` points the CLI at our EU edge. Agents only read: they never create, change or delete
anything in Axiom (the dataset, the dashboards and, later, monitors are OpenTofu's,
`infra/terraform/live/dev/axiom`).

```sh
axiom query "['heisreal-dev'] | where ref == '<reference>'" --start-time -1h -f json
```

`-f json` prints one JSON object per line; `--start-time` takes `-1h`, `-1d` or a timestamp. Keep
the window as short as the question allows. Dotted names need brackets (`['service.name']`). A
query that names a field nobody has written yet fails with "field … not found" (Axiom only knows
fields it has seen; the full list is `libs/logging/src/fields.ts`), so check the fields first.

```kusto
// Everything one request wrote, in order (from the reference a person sends)
['heisreal-dev'] | where ref == "1a4c4701-e029-3187-a10c-05bd785d8f90" | sort by _time asc
  | project _time, ['service.name'], event, outcome, ['http.route'], ['http.status_code'], message
// Failed requests by service and route
['heisreal-dev'] | where event == "request" and ['http.status_code'] >= 400
  | summarize count() by ['service.name'], ['http.route'], outcome
// A service's last start-up: the lines with no event, newest first, and the revision that started
['heisreal-dev'] | where ['service.name'] == "api-user" and isempty(event)
  | sort by _time desc | take 10 | project _time, ['service.revision'], context, message
// First requests after a cold start, and how long they took
['heisreal-dev'] | where ['process.cold_start'] == true
  | project _time, ['service.name'], ['http.route'], ['http.duration_ms']
```

## The events

| `event`        | One per                                     | Has `ref`                     |
| -------------- | ------------------------------------------- | ----------------------------- |
| `request`      | API or website request                      | yes                           |
| `job`          | media job at the worker; call to the writer | yes                           |
| `search`       | search (terms plain, who searched hashed)   | **no**, nothing joins it      |
| `error`        | unexpected error, the moment it happens     | yes, with `stack_trace`       |
| `error_report` | browser crash, "no answer" or stuck player  | yes                           |
| (none)         | start-up, background work                   | no (`ref` if after a request) |

Main fields: `ref`, `service.name`, `http.route`, `http.status_code`, `http.duration_ms`,
`outcome` (`ok`, `input_refused`, `not_found`, `rate_limited`, `restarting`, `refused`, `error`),
`action`, `error.type` / `error.code`, `user.id`, `user.session_hash`, `story.id`, `story.title` (plain, never
hashed, on events whose request already had the title: saving, editing, sending, reading, deleting
and moderating a story; otherwise look the `story.id` up),
`db.total_ms` / `db.slowest`, `external.<bunny|clerk|stripe|resend>.ms`, `job.id`, `job.steps`, `job.duration_ms` (a job's whole time),
`process.cold_start` / `process.uptime_ms` (the first request or job a running copy handled, and how
long it had been up), and on api-public-read `cache.hit`, `cache.stale`, `cache.age_ms`,
`cache.not_modified`.
The full list is in the decision doc, under the log event shape.

**The website's `request` events** (`service.name == "web"`) have the same `http.route`,
`outcome` and `http.duration_ms` as the APIs', so failure share and p95 include it. The route is
Next's route pattern (`/stories/[slug]`, `/_not-found` for a missing page), never the address; the
address's path (without its query) is `http.path`, and `http.proxy_ms` is the proxy's own part.
`http.path` is allowed next to the plain IP and may name a story (LGG-2).
They have **no `http.status_code`**: Next streams every page, sending its status with the first
bytes, and only then learns the page's result (a missing story is sent as `200` with the "not
found" page), so the status sent isn't known. `outcome` is the page's result (`not_found`,
`error`); count failures by it. The proxy starts the event and it is written when the page has
been sent (`apps/web/src/lib/request-end.ts`). Written without route, time and the page's result,
as the proxy knew it: one whose page never finished (after a minute), and requests that shared a
trace id with another in flight (a visitor can send the same `traceparent` twice; neither is
matched to the other's page). A server error while making the page also sets `outcome: "error"`
and `error.type` on it, beside its own `event: "error"` line with the stack.

**Fields that only some events have.** `action` is set only by routes that change something
(`account.erase`, `error_report.send`, `settings.save`, `themes.save`, `legal.publish`), and
`account.create` on the api-user request whose sign-in created the person's account: no
`action` means no such request was made. `error.code` is set on refusals and failures with a code
of ours (`service_restarting`, `story_not_found`…); a `not_found` keeps it off, and an unexpected
error has only `error.type`. `search.result_count` is the number of stories the search showed:
on the website's search events (every search people make, written with the request's event once
the page is sent; the stories page keeps the number with its saved copy, so a search answered
from memory has it too) and on api-public-read's for other callers. A website search written
without its page (above) has none. One event per search, never
two. A website search whose page never finished has none.

## Reading with gcloud

Read-only; any developer login with Logs Viewer. `--project heisreal-dev` for dev (prod at Go
live). Add `--freshness=7d` (default 1 day) for older lines, `--limit` to cap them, and pipe to
`pnpm -s logs -v` for one readable line per event:

```sh
gcloud logging read '<filter>' --project heisreal-dev --freshness=1d --format=json | pnpm -s logs -v
```

In the **Logs Explorer** (Cloud Console → Logging → Logs Explorer, project `heisreal-dev`), paste
the same filter into the query box.

### From a reference to the cause

Someone sends "Reference: 019ab7c4-…". Every line of that request has it:

```sh
gcloud logging read 'jsonPayload.ref="019ab7c4-3df6-7f13-9030-75f14addacc4"' \
  --project heisreal-dev --freshness=7d --format=json | pnpm -s logs -v
```

1. The `request` (or `job`) event says what happened: `outcome`, `error.type/code`, `http.route`,
   timings, who.
2. An unexpected error also has its `event: "error"` line with `stack_trace` (also in Error
   Reporting).
3. Cloud Run's own line for it (status, latency, IP): the same id without dashes as the trace,
   `trace="projects/heisreal-dev/traces/019ab7c43df67f13903075f14addacc4"`.

A reference with no lines never reached us; a UUID v7 still tells you when it was made (its first
12 hex digits are the Unix time in milliseconds).

### A request's timeline (spans)

Every request and job is also an OpenTelemetry span in Axiom's `heisreal-traces` dataset, with its
database queries and outside calls (Clerk, Bunny) as child spans; on the website, Next's own spans
(render, fetches) too. The trace id is the reference without dashes. To open the timeline: Axiom →
Query, then

```kusto
['heisreal-traces'] | where trace_id == "019ab7c43df67f13903075f14addacc4"
```

and pick any row's trace id to open the trace view (waterfall). Or query the slowest yourself (the
Service health dashboard's "Every API endpoint" table, below, names the slow routes):

```kusto
['heisreal-traces'] | where kind == "server" and ['service.name'] == "api-user"
  | top 20 by duration desc | project _time, name, duration, trace_id
```

Span names are route patterns (`GET /v1/stories/:id`), `db <query name>` and `<service>
<method>`; attributes are only plain low-variety fields (route, method, status, outcome, error type
and code, query name, job name, cold start and uptime), never anything about a person or story; in Axiom they are under
`attributes.` (`['attributes.http.route']`), and `service.name` is top level. The dataset holds dev
and production (later) together: each span carries `deployment.environment.name` (`dev`, `prod`) as a resource
attribute, with `service.region` and `service.instance` (check the exact field names with
`getDatasetFields` once spans have arrived). Only request and job timelines are there: Next's
start-up work (an instance loading its route modules) is not sent, nor our own sends to Axiom
(the log sink's fetch, which Next records inside a page request: any span whose host is
`AXIOM_DOMAIN` is dropped). Spans the services
couldn't send are counted in their `Couldn't send spans to Axiom` warning (stdout, at most once a
minute). The media worker's job span continues the trace of the request that queued the job
(the message's `traceId`, below), as a root span of that trace; its calls to the result writer
continue it. A website page's calls to api-public-read continue the page's trace too (LG-16).

### Following a page visit or a video: one search

One trace id now covers each of these, so one search finds every service's part:

- **A page visit:** the website's `request` event, Next's render and fetch spans, and
  api-public-read's `request` events and spans for that page all carry the page's trace id
  (web sends api-public-read only the `traceparent` header: `docs/api-conventions.md`).
- **A video, from the click to the finished file:** the request that queued a media job (api-user
  for an upload or Bunny's webhook, the result writer for a picture video and its check) puts its
  trace id in the job's message as `traceId`. The worker's `event: "job"` and span carry it as
  their `ref`, and the result writer's events for the job carry it too. So a picture video's
  render and its check share the trace of the check that opened them.

```kusto
['heisreal-dev'] | where ref == "019ab7c4-3df6-7f13-9030-75f14addacc4" | order by _time asc
['heisreal-traces'] | where trace_id == "019ab7c43df67f13903075f14addacc4"
```

Not joined: the 18:00 resend (housekeeping runs outside any request), and messages sent before
this change, start a new trace in the worker. Follow those by `job.id` (below).

### A person's visit

Find one of their events (by user id, or by a reference they sent), take its
`user.session_hash`, then read the whole visit in order:

```sh
gcloud logging read 'jsonPayload.user.id="user_2abc…"' --project heisreal-dev --freshness=7d --limit=1 --format='value(jsonPayload.user.session_hash)'
gcloud logging read 'jsonPayload.user.session_hash="hk1:…"' --project heisreal-dev --freshness=7d --order=asc --format=json | pnpm -s logs
```

`user.token_hash` answers "was this exact token used?" the same way. Search events have neither
(they are their own events): a person's searches can't be found this way, and don't build tooling that does.

### Errors

```sh
# Requests and jobs that failed on our side
gcloud logging read 'severity>=ERROR AND jsonPayload.outcome="error"' --project heisreal-dev --format=json | pnpm -s logs
# The stack traces (or Error Reporting in the Console)
gcloud logging read 'jsonPayload.event="error"' --project heisreal-dev --format=json | pnpm -s logs -v
# One kind of failure
gcloud logging read 'jsonPayload.error.code="video_mismatch"' --project heisreal-dev --format=json | pnpm -s logs
# Refusals and rate limits (warnings)
gcloud logging read 'jsonPayload.outcome=("input_refused" OR "rate_limited")' --project heisreal-dev --format=json | pnpm -s logs -v
```

Long text (story text, transcripts, request bodies) is in full on `error`, `input_refused` and
`rate_limited` events (`debug.plain_content: true`), and only a hash otherwise. An API logs only an
address's first refused request in each window, without its address, and reads that request's body
for the line; the rest are answered without reading their body and write nothing (REQ-LIM-021). The
website does the same for page loads and the sitemap: one line per address per window, with the
method and path, never the address. A
failed story save
logs its words in full on purpose, to see malicious input (LGG-4). Deleting an account doesn't remove
its log events; they age out after 30 days. A story's title is not part of the
hashing rule: it is never hashed, and `story.title` sits in plain beside the hash of the request
content that holds it (LGG-3).

### Slow calls

```sh
gcloud logging read 'jsonPayload.http.duration_ms>2000' --project heisreal-dev --format=json | pnpm -s logs
gcloud logging read 'jsonPayload.db.total_ms>500' --project heisreal-dev --format=json | pnpm -s logs -v   # db.slowest names the query
gcloud logging read 'jsonPayload.external.bunny.ms>1000' --project heisreal-dev --format=json | pnpm -s logs -v
```

### Media jobs

The worker writes one `event: "job"` per delivery (`job.id`, `job.name` `media.check` or
`media.render`, `job.steps` with each step's time and outcome, `job.output_bytes`,
`job.delivery`: `SUCCESS`, `RETRY` or `DROP`). It sends its `ref` to the result writer, so the
writer's events for that delivery carry the same `ref`. The writer's answer events keep
`job.arrived_at`, the time stale answers are ordered by. If the worker hung up while the writer was
still busy, the writer's last facts (`job.failure_code`, `job.retry`, `job.result`) come on their own
line ("Media job call finished after the worker hung up") with the same `ref` and `job.id`, so the
query below still finds them. To follow one job across its deliveries:

```sh
gcloud logging read 'jsonPayload.job.id="01JC00000000000000000000AB"' --project heisreal-dev --freshness=7d --order=asc --format=json | pnpm -s logs -v
# Only the worker's lines (start-up, certificate renewals, jobs)
gcloud logging read 'logName="projects/heisreal-dev/logs/media-worker"' --project heisreal-dev --format=json | pnpm -s logs
```

**Joined by the message (LG-11):** Dapr's Google Pub/Sub component (1.19) doesn't hand message
attributes to the worker, so the request that queued a job also puts its trace id in the message
body (`traceId`, worker.yaml `MediaJob`). The worker's `ref` is that id; without one (the 18:00
resend, an older message) or with one that isn't a 32-hex trace id, the worker makes a new one.
Then join by `job.id` or the video's id (`job.video_id`).

**No `job` events at all?** Jobs exist only while the media worker runs (on Joel's machine,
`docs/runbooks/media.md`, "Running the media worker") and someone uploads a video or audio story.
Check in this order:

1. Were any jobs queued? Without uploads there are none: Pub/Sub's `media-jobs` topic has no
   messages and `media-worker-media-jobs` has none waiting (Cloud Console → Pub/Sub, or Monitoring's
   `subscription/num_undelivered_messages`).
2. Is the worker running? Its start-up line (`started`) is in Google's `media-worker` log and in
   Axiom: `['heisreal-dev'] | where ['service.name'] == "media-worker" | sort by _time desc | take 5`.
   None: start it with `tools/scripts/media-worker.sh`.
3. In Google but not Axiom? The worker writes `Logs go to stdout only, not to Axiom` at start-up
   when the Axiom settings are missing (the script sets them), or a token warning when it can't read
   `axiom-ingest-token` as `media-worker` (OpenTofu grants it).

More on the media pipeline: `docs/runbooks/media.md`.

## Dashboards

Four Axiom dashboards read `heisreal-dev`. They are
OpenTofu's (`infra/terraform/live/dev/axiom`, one `dashboard-*.tf` file each): a change made in
Axiom's editor is undone at the next apply, and the weekly drift check reports it. Change the file
instead, following the `building-dashboards` skill (`.agents/skills/building-dashboards/SKILL.md`).
Auto-refresh is off: a dashboard only queries while it's open, and every query uses the free plan's
10 GB-hours a month. Each opens on the last 7 days compared with the 7 days before (dev traffic comes
in bursts, so 24 hours is often empty), and each answers one question in its top row.

| Dashboard                                         | Question                                                                                                       | Charts                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service health (heisreal-dev)                     | Is the site answering people, and if not, which service is failing?                                            | requests that failed, pages and APIs (%); p95 time, pages and APIs (ms); refused by a rate limit (%); requests from people; p95 time by service, successful, all callers (ms); what failed (top 10); every API endpoint (p95 cold, warm and cache read, cache hit rate, lines crossed); folded "Causes": cold against warm time |
| Jobs (heisreal-dev)                               | Did last night's background work finish, and did anything fail?                                                | housekeeping chores run per night; chores that failed (red above 0); rows deleted per chore; media jobs that failed (%), per day by outcome, p95 time by kind, failures by kind and code (empty until media job events reach Axiom)                                                                                             |
| How the site is used (heisreal-dev)               | Who is using the site, on what, and are they finding stories?                                                  | page requests, signed-in people, new accounts and searches (per day); people signed in and anonymous, tests and bots; pages by kind (route pattern); device and browser; top search terms; themes searched for                                                                                                                  |
| Most active accounts and addresses (heisreal-dev) | Which accounts and addresses use the site most, and does any of that look like one person or bot overdoing it? | most active accounts (email, role, IP addresses); most active IP addresses (requests, accounts seen)                                                                                                                                                                                                                            |

**Headline numbers count people only** (`local.people` in `main.tf`, read from allowed fields; no
chart reads the user agent): not uptime checks (`rate_limit.group` health), not headless Chrome or
curl (`client.device` bot), and only events with a browser (`client.browser`), which leaves out
Playwright's API client, the website's own server calls to the APIs and link previews. The
behavioural test that poses as a real browser shows as Chrome 141 and is left out by name; a new
test that fakes a real browser must be added there. "What failed" shows all callers, tests
included, and "p95 time by service" and "Every API endpoint" all callers but uptime checks.

**Amber and red lines** (DASH-5): requests that failed 0.2% / 1%; p95 time 500 / 1,500 ms; refused
by a rate limit 1% / 5%; any failed housekeeping chore is red. In "Every API endpoint", a route's
warm and cache-read p95 500 / 1,500 ms and its cold-start p95 3,000 / 8,000 ms (red at 4,000 ms
for `GET /v1/site-videos/:key`, which the website stops waiting for after 5 s); its last column
names each line crossed. Times are successful requests only; the cache columns show a dash for
services without a memory cache (only api-public-read has one).

**The website's numbers:** from 1 Dec 2026 its page events (`service.name` web) carry Next's
route pattern (`http.route`, for example `/stories/[slug]`), the page's result (`outcome`,
`error.type`) and its time (`http.duration_ms`), but no `http.status_code`. So the failure share
and both p95 charts count website pages and the APIs from the same request events. Website events
written before that, or written before their page ended, say `ok` without knowing the result: the
failure share leaves them out (a website event counts only with a route, or a result other than
`ok`), and they have no time. A website failure sets `outcome` `error` on its page event; its ERROR
lines show in "What failed". "Pages by kind" on site use counts people's GETs by route pattern
(prefetches included: no field a chart may read marks a prefetch); every story page is one kind,
and no chart reads `http.path`, which holds a story's own address. No dashboard query joins or
unions datasets: Axiom's dashboards do not run joins.

**From a slow route to its timeline:** find the route in "Every API endpoint", query its slowest
spans in `heisreal-traces` (above) and open the trace view from a row, or search the logs with the
same id written with dashes as `ref`. A trace id is a random id, not a person.

**What a chart may show** (LG-8, LG-14d, DASH-2): never one story or address; people
counted with `dcount`. One exception, on the "Most active accounts and addresses" dashboard: its two
tables, "Most active accounts" (email, role, staff included, and the IP addresses each used) and
"Most active IP addresses" (requests, and the accounts seen on each), are the only charts that name
an account or an IP address; addresses are already logged plain, so nothing new is stored. "New
accounts" counts requests with `action` `account.create`: api-user writes it on the request whose
sign-in created the person's account row (DASH-3). Signed-in against anonymous page requests
split the "people" line of the traffic chart by `user.signed_in`, which the website writes on each
page event from Clerk's `__client_uat` cookie (present and not 0; LGG-1): a hint that runs
slightly high, since a session that ended while the browser was closed still counts until Clerk's
script runs again. Not drawn yet: searches that found nothing (`search.result_count` never arrives). Themes show as theme ids: search events carry no theme name.

## Counts (stats)

Stats are Axiom queries, grouped **only** by route, service, outcome, action or day,
**never** by person, story or address, for example
`['heisreal-dev'] | where event == "request" | summarize count() by ['service.name'], ['http.route'], outcome`.
The dashboards above hold the usual ones. Nothing is set up in Google for stats (no Log Analytics,
metrics or dashboards). When Axiom can't be used, count a day's events locally with `jq`, keeping to the same groups:

```sh
# Requests by route and outcome, last day
gcloud logging read 'jsonPayload.event="request"' --project heisreal-dev --freshness=1d --format=json \
  | jq -r '.[].jsonPayload | "\(.service.name) \(.http.route) \(.outcome)"' | sort | uniq -c | sort -rn
# Actions by outcome
gcloud logging read 'jsonPayload.action:*' --project heisreal-dev --freshness=1d --format=json \
  | jq -r '.[].jsonPayload | "\(.action) \(.outcome)"' | sort | uniq -c | sort -rn
# Searches per day and outcome, and how many found nothing
gcloud logging read 'jsonPayload.event="search"' --project heisreal-dev --freshness=7d --format=json \
  | jq -r '.[] | "\(.timestamp[0:10]) \(.jsonPayload.outcome) \(if .jsonPayload.search.result_count == 0 then "no_results" else "results" end)"' | sort | uniq -c
# Cold starts per service and day: how many, and their average and slowest time
gcloud logging read 'jsonPayload.process.cold_start=true' --project heisreal-dev --freshness=7d --format=json \
  | jq -r 'map({k: "\(.timestamp[0:10]) \(.jsonPayload.service.name)", ms: .jsonPayload.http.duration_ms}) | group_by(.k)[]
      | "\(.[0].k) cold_starts=\(length) avg_ms=\(map(.ms // 0) | add / length | floor) max_ms=\(map(.ms // 0) | max)"'
# Memory-cache hit rate on api-public-read, per route and day (stale = served while the database was away)
gcloud logging read 'jsonPayload.service.name="api-public-read" AND jsonPayload.cache.hit:*' --project heisreal-dev --freshness=1d --format=json \
  | jq -r 'map({k: "\(.timestamp[0:10]) \(.jsonPayload.http.route)", c: .jsonPayload.cache}) | group_by(.k)[]
      | "\(.[0].k) requests=\(length) hit_pct=\((map(select(.c.hit)) | length) * 100 / length | floor) stale=\(map(select(.c.stale)) | length) not_modified=\(map(select(.c.not_modified)) | length)"'
```

A job's cold start (the result writer, the media worker) has no `http.duration_ms`; use
`job.steps` there.

`gcloud logging read` returns every matching entry unless you add `--limit`; keep `--freshness`
short (reading is free within Google's quotas, but keep it to what you need).

## Local runs

Services write the same JSON locally. Pipe a service's output through the pretty-printer:

```sh
pnpm nx serve api-user 2>&1 | pnpm -s logs        # time, severity, service, event, message, outcome, ref
pnpm nx serve api-user 2>&1 | pnpm -s logs -v     # plus every other field
```

Locally there is no project, so events have no `logging.googleapis.com/trace` field, and hashes
use the fixed development keys.
