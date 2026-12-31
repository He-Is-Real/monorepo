# Restore runbook: getting the database back from a backup

**Last drill: 2026-11-22, passed** (dev, nightly backup of 2026-11-22 02:30 UTC, restored into a
throwaway local copy; about 5 minutes end to end). Previous drill: 2026-10-05, passed.

Run the drill every few months and after big schema changes, and update the line above.

## Contents

- What a backup is
- The drill (dev)
- A real restore
- Results of the last drill (2026-11-22)

## What a backup is

Every night at 02:30 London time a Kubernetes job exports the whole `heisreal/main` database (schema,
logins and rows) to one text file and uploads it to Cloud Storage:

```
gs://heisreal-<env>-db-backups/surrealdb/heisreal-main-<YYYYMMDDTHHMMSSZ>.surql
```

The job signs in as the read-only `backup` login and can only create files, never read or
overwrite older ones. Files are deleted after 23 days, and a developer can bring a
deleted one back for 7 more days (the bucket's soft delete). They hold Article 9 data (people's
testimonies): download them only to your own machine, and delete them when you're done.

```mermaid
flowchart LR
  db[(Live database<br/>heisreal / main)] -- nightly export --> file[backup file<br/>in the UK bucket]
  file -- drill: download --> copy[(Throwaway copy<br/>on your machine)]
  copy -- compare counts<br/>and schema --> db
  logs[api-user's erasure log lines] -- replay erasures<br/>since the backup --> copy
```

## The drill (dev)

Never import into the live database. The drill restores into a SurrealDB container on your own
machine that lives in memory and disappears when stopped.

You need: `gcloud` signed in, Docker, `kubectl` and access to the dev project. Before you start,
check no OpenTofu apply is running on dev (an apply may run a schema migration under you):

```bash
gh run list -R He-Is-Real/monorepo --workflow "OpenTofu apply" -L 3
```

### 1. Download the newest nightly backup

```bash
gcloud storage ls -l gs://heisreal-dev-db-backups/surrealdb/ | sort -k2 | tail -3
BACKUP=heisreal-main-20261122T023003Z.surql   # the newest one from the list
DRILL=$(mktemp -d /tmp/restore-drill.XXXX)            # 700: only you can read it
gcloud storage cp "gs://heisreal-dev-db-backups/surrealdb/$BACKUP" "$DRILL/restore.surql"
chmod 600 "$DRILL/restore.surql"
head -c 300 "$DRILL/restore.surql"                     # starts with "OPTION IMPORT;"
```

To take a fresh backup instead: see "Backups and restore" in `infra/k8s/surrealdb/README.md`
(`backup_run`). The nightly file is simpler and tests what we would really use.

### 2. Start a throwaway SurrealDB with the same version as live

Use the image pinned in `infra/k8s/surrealdb/base/kustomization.yaml` (today our patched build).

```bash
IMG=ghcr.io/he-is-real/surrealdb:v3.2.4-jwt11@sha256:72921e733c0598223df14b8329a2c842ec54e2adf828639954d959307c7e7ed7
docker run -d --rm --name restore-drill -p 127.0.0.1:18000:8000 -v "$DRILL:/drill:ro" \
  --user "$(id -u):$(id -g)" "$IMG" start --user root --pass drillpass memory
docker exec restore-drill /surreal version
```

`drillpass` is a local password for this container only. The container runs as you
(`--user`), so it can read the private backup file without opening it to other users.

### 3. Import the backup

```bash
docker exec restore-drill /surreal import --endpoint http://localhost:8000 \
  --username root --password drillpass --namespace heisreal --database main /drill/restore.surql
```

Expect `Import executed with no errors` (about one second for dev's ~230 KB file).

Two helpers for the checks below, one for the copy and one for live dev (live is read through the
read-only `backup` login, over a port-forward; it changes nothing):

```bash
copy() { docker exec -i restore-drill /surreal sql --endpoint http://localhost:8000 \
  --username root --password drillpass --namespace heisreal --database main --hide-welcome --json; }

# No gke-gcloud-auth-plugin here, so kubectl gets a token directly.
kubectl --token="$(gcloud auth application-default print-access-token)" \
  -n database port-forward svc/surrealdb 18001:8000 &
PF=$!
export BP="$(gcloud secrets versions access latest --secret=surreal-backup-password --project=heisreal-dev)"
live() { docker run --rm -i --network host "$IMG" sql --endpoint http://127.0.0.1:18001 \
  --auth-level database --username backup --password "$BP" \
  --namespace heisreal --database main --hide-welcome --json; }
```

### 4. Compare row counts with live

```bash
cat > "$DRILL/counts.surql" <<'EOF'
LET $t = object::keys((INFO FOR DB).tables);
RETURN object::from_entries($t.map(|$n| [$n, (SELECT VALUE count() FROM ONLY type::table($n) GROUP ALL LIMIT 1) ?? 0]));
EOF
copy < "$DRILL/counts.surql"
live < "$DRILL/counts.surql"
```

Every table should be there with the same or a plausible count. Live keeps changing after 02:30, so
for any table that differs, list the rows only one side has and check they were written after the
backup (look at their `at`, `addedAt` or `queuedAt` times):

```bash
echo 'SELECT VALUE id FROM storyFile;' | copy
echo 'SELECT VALUE id FROM storyFile;' | live
```

### 5. Compare the schema with live

The schema should match live exactly, except for migrations merged after the backup.

```bash
TABLES=$(echo 'RETURN object::keys((INFO FOR DB).tables);' | copy | grep -v '^$' \
  | python3 -c 'import json,sys; print(" ".join(json.load(sys.stdin)[0]))')
Q="INFO FOR DB;"; for t in $TABLES; do Q+=" INFO FOR TABLE \`$t\`;"; done
echo "$Q" | copy | grep -v '^$' > "$DRILL/copy-schema.json"
echo "$Q" | live | grep -v '^$' > "$DRILL/live-schema.json"
diff <(python3 -m json.tool --sort-keys "$DRILL/copy-schema.json") \
     <(python3 -m json.tool --sort-keys "$DRILL/live-schema.json")
```

Known difference: the restore drops the comments on the database logins (`backup`, `migrator`,
`dev_seed`). Harmless; the next SurrealDB init puts them back.

### 6. Spot reads

```bash
copy <<'EOF'
LET $s = (SELECT VALUE story FROM storyFile WHERE format = 'video' LIMIT 1)[0];
SELECT id, title, fn::story::status_of($this) AS status, submitter,
  (SELECT id, format, sizeBytes, storyVersion FROM storyFile WHERE story = $parent.id) AS files
  FROM ONLY $s;
SELECT id, status, termsOfUse, termsOfUseAgreedAt, testimonyConsent, testimonyConsentAgreedAt,
  sharingPrinciples, sharingPrinciplesAgreedAt
  FROM user WHERE testimonyConsent != NONE LIMIT 2;
SELECT VALUE fn::story::status_of($this) FROM story;
SELECT id, release_date FROM termsOfUseAgreement, testimonyConsent, socialMediaSharingConsent, privacyNotice, sharingPrinciples, preparationGuidelines, guidingQuestions;
EOF
```

Expect: the story with its file rows, people with consent pointers and dates, stories in their
states, the legal texts, the sharing principles and the Get ready texts.

### 7. Replay erasures since the backup

A backup still holds people who deleted their account after it was taken. api-user logs every
erasure (`action` is `account.erase`).

**Use only a backup less than 29 days old, by the time in its file name.** The logs are kept for 30 days. For
an older backup, the erasures made just after it are gone from the logs, so those people would come back.
A nightly file is deleted before it gets that old, but one brought back from the soft delete can be older.
Check the age again when you run the searches below: a backup can pass 29 days while you work.

If no newer backup will do, stop before the site opens again and ask the owner.

Find every erasure from 30 minutes before the time in the backup's file name. The file is named after the
export ends, so this covers erasures made while it ran:

```bash
PROJECT=heisreal-dev              # the project the backup came from
DB_URL=http://127.0.0.1:18000     # these three name the restored database, never the old one
DB_NS=heisreal
DB_NAME=main

gcloud logging read 'resource.labels.service_name="api-user"
  AND jsonPayload.action="account.erase"
  AND timestamp>="2026-11-22T02:00:00Z"' --project "$PROJECT" \
  --format='value(timestamp,jsonPayload.erasure.user_record,jsonPayload.erasure.reason,jsonPayload.user.id,jsonPayload.ref)'
```

Each line is the time, the person's record, the reason, their Clerk id and the request's `ref`. A person who
closed the page early has no Clerk id on that line: it is on the request's own event with the same `ref`. An
erasure Clerk told us about (`clerk_user_deleted`) has none, and needs none.

The nightly clean-up erases accounts that never agreed to the terms, and logs their ids in its own line:

```bash
gcloud logging read 'resource.labels.job_name="housekeeping"
  AND jsonPayload.task="never-agreed-accounts"
  AND jsonPayload.dryRun=false
  AND timestamp>="2026-11-22T02:00:00Z"' --project "$PROJECT" \
  --format='value(timestamp,jsonPayload.ids)'
```

For each id there, the replay below is `replay user:<id> terms_never_agreed`.

**If the old database can still be read, use its list too.** api-user or the clean-up can stop after erasing
someone and before logging it. Every erased person is still a row in the old database:
`SELECT VALUE id FROM user WHERE status = 'deleted';`. Replay each one that neither search found, with the
reason `account_deleted`; for people already erased in the backup, `replay` says there is nothing to erase.

If the old database can't be read, the searches alone don't prove that everyone was found: ask the owner
before the site opens again.

For each one, erase the person again in the restored database. Only api-user's login may erase
(root is refused on purpose), so sign in as api-user:

```bash
AP="$(gcloud secrets versions access latest --secret=surreal-api-user-password --project="$PROJECT")"
TOKEN=$(curl -sS -X POST "$DB_URL/signin" -H 'Accept: application/json' \
  -d "{\"ns\":\"$DB_NS\",\"db\":\"$DB_NAME\",\"ac\":\"svc\",\"name\":\"api_user\",\"secret\":\"$AP\"}" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')
unset AP

# Runs SQL as api-user and prints the last statement's result; fails if any statement did.
as_api_user() {
  curl -sSf -X POST "$DB_URL/sql" -H 'Accept: application/json' -H "Authorization: Bearer $TOKEN" \
    -H "surreal-ns: $DB_NS" -H "surreal-db: $DB_NAME" --data-binary "$1" | python3 -c '
import json, sys
results = json.load(sys.stdin)
if not results or any(r["status"] != "OK" for r in results):
    sys.exit("The database refused it: " + json.dumps(results))
print(results[-1]["result"] or "")'
}

# replay <person's record> <reason> [Clerk id], each from the log line. Any failure says FAILED.
replay() {
  local clerk
  clerk=$(as_api_user "SELECT VALUE clerkUserId FROM ONLY $1;") ||
    { echo "$1: FAILED to look them up" >&2; return 1; }
  clerk=${clerk:-${3:-}}
  if [ -z "$clerk" ]; then echo "$1: nothing in the copy to erase, and no Clerk id given"; return; fi
  as_api_user "BEGIN TRANSACTION; fn::account::erase('$clerk', '$2'); COMMIT TRANSACTION;" > /dev/null ||
    { echo "$1: FAILED to erase them" >&2; return 1; }
  echo "$1: erased"
}

replay user:xxxxxxxx account_deleted user_xxxxxxxx
```

Run it for every line, every id and everyone on the old database's list. On FAILED, stop and find out why: that person's account and stories are still in the
copy.

Use the reason from the log line. The first erasure logs before it works through its deletion
queue, so with `account_deleted` the Clerk account deletion may never have finished; replaying with
the same reason queues it again, and Clerk treats an account that's already gone as done. The
person's video files are queued for deletion again; Bunny treats a missing video as done. Afterwards the
user row is `status = 'deleted'` with no Clerk id or agreements, and there is an `erasedIdentity` row that
stops them being signed in again.

A person who joined after the backup is not in the copy. With their Clerk id, `replay` still writes the
`erasedIdentity` row, but queues nothing: for `account_deleted`, delete them in the Clerk dashboard if they
are still there.

On a drill with no erasures since the backup, try it on any test person in the copy to check the
step still works.

### 8. Clean up

```bash
docker stop restore-drill          # the copy lived in memory; it's gone
kill $PF                           # end the port-forward
rm -rf "$DRILL"
unset BP TOKEN CLERK REASON
```

Then update "Last drill" at the top of this file.

## A real restore

Not drilled end to end yet; the drill covers each step except importing into a live instance.

Steps 1 and 7 of the drill name dev's project and bucket: use the ones you are restoring.

1. Take the site offline and stop writes to the database (through OpenTofu, like every cloud change). It
   stays offline until step 7: the backup still holds the published stories of people who have since deleted
   their account. In the same change set `housekeeping`'s `dry_run = true` in that environment's `gcp` root:
   the nightly clean-up would delete files whose stories the backup doesn't have. Until step 8, never run the
   job with `HOUSEKEEPING_DRY_RUN` overridden. Also in the same change:
   - suspend the nightly backup (`suspend: true` in `infra/k8s/surrealdb/base/backup-cronjob.yaml`). A backup
     of the restored database before step 5 is done would bring erased people back, under a new date;
   - on dev, set `dev_database_reset = null` in the `cluster` root, and leave it so. A backup from before the
     last reset doesn't record it, so the migration would wipe the restored database. Every deploy to dev also
     puts the dummy data back: before this change goes in, turn off the "Dev behavioural tests" and "Reset dev
     data" workflows (`gh workflow disable`), for as long as dev must keep the restored data.

   Pausing stops new runs, not ones already started or queued. Wait until none is left, in this order (the
   workflows and `dev-seed` are dev's only; `PROJECT` is the project you are restoring):

   ```bash
   for w in "Dev behavioural tests" "Reset dev data"; do    # prints the runs not finished yet
     gh run list -R He-Is-Real/monorepo --all --workflow "$w" -L 50 --json status,url \
       -q '.[] | select(.status != "completed") | .url'
   done
   for job in dev-seed housekeeping; do
     gcloud run jobs executions list --job "$job" --region europe-west2 --project "$PROJECT"
   done
   # kubectl's context must be the cluster you are restoring.
   kubectl --token="$(gcloud auth application-default print-access-token)" -n database get jobs
   ```

2. Pick the newest backup from before the problem, less than 29 days old by the time in its file name (the
   drill's step 7 says why). The drill's step 1 lists and downloads the ones from the last 23 days. Only if none
   of those will do, use "Bring back a deleted backup" below.
3. Import it into a new, empty database on the instance (or a new instance), as above but against
   the real endpoint. Never import over a database that has data.
4. With the site still offline, point the services and the database Jobs at the restored database (OpenTofu).
   The migration Job takes its namespace and database from `infra/k8s/surrealdb/base/settings.yaml` and its
   address from its own manifest: left alone, it migrates the old database.
5. Replay every erasure since the backup, from both searches and the old database's own list (the drill's step 7), with `DB_URL`, `DB_NS` and
   `DB_NAME` set to the restored database: the old one may accept the same commands. This is required: people
   who deleted their account must stay deleted.
6. Check that step 1's changes are applied, then run the schema migration on the restored database so the schema matches main. A plain cluster apply shows
   no diff if the migrations haven't changed, so force the Job to run again:
   `tools/scripts/tf.sh cluster plan -replace='module.cluster.kustomization_resource.migrate' -out=cluster.plan`,
   read the plan (it must name the restored database), `tools/scripts/tf.sh cluster apply cluster.plan`, then
   check the new Job completes ("Order: migrate, then deploy" in `infra/k8s/surrealdb/README.md`). Then
   check on the restored database itself that main's newest schema change is there, and that
   the backup's people and stories, apart from those erased in step 5, still are.
7. Only when steps 5 and 6 have finished: bring the site back, check it, and turn the nightly
   backup on again.
8. Decide what happens to videos, audio and pictures uploaded after the backup. The clean-up's dry-run log
   lists only part of them: a video or audio file appears once it is 48 hours old, each chore lists at most
   `max_deletions` a run, and a picture with no row in the restored database is never listed or deleted. Then
   set `dry_run` back to `false`: from the next night it deletes what it lists for good.

### Bring back a deleted backup

For 7 days after its deletion, a backup can be brought back. **Ask the owner first.** Bringing it back makes a new
copy, and that copy can be recovered for 7 days after you delete it. Words that people deleted are then kept
longer than the 30 days or so in REQ-DAT-052.

```bash
BUCKET=gs://heisreal-dev-db-backups      # the project you are restoring
gcloud storage ls -l --soft-deleted "$BUCKET/surrealdb/"
# Choose by the time in the file name, less than 29 days ago. Copy the name with its #number.
FILE='heisreal-main-<YYYYMMDDTHHMMSSZ>.surql#<number>'
gcloud storage restore "$BUCKET/surrealdb/$FILE" --if-generation-match=0   # refuses if a live file has the name
```

Download it as in the drill's step 1, with the name without `#number`. The bucket now shows today's date for the
copy and would keep it 23 more days. Check that the download is complete, then delete the copy at once:

```bash
gcloud storage rm "$BUCKET/surrealdb/${FILE%%#*}"
```

## Results of the last drill (2026-11-22)

- Backup: `heisreal-main-20261122T023003Z.surql`, 229 KB, imported with no errors in about 1 s.
- All 31 tables present. Counts: 11 people (10 with terms of use and testimony consent pointers),
  26 stories (approved, pending, editing, rejected), 21 file rows, 46 status log rows, 19 themes in
  4 categories, one version each of the terms of use, testimony consent, social media consent and
  privacy notice, 0 blocked emails or IPs, 0 erasure tombstones. Live matched except rows written
  after 02:30 (2 file rows from a test upload at 15:44, 2 blocked emails added at 16:31, media jobs
  and status logs rewritten by the day's tests and apply).
- Schema: 62 functions, 49 events, 22 indexes, 172 fields, permissions on all 31 tables, both
  access methods (Clerk and service logins). Identical to live except a function and an event
  changed by a migration merged at 16:40 (pictures have no smallest size), and the login comments
  above.
- Spot reads: a video story with its file row; people's consent pointers with dates.
- Erasure replay: no erasures since the backup; replay tried on one test person in the copy and
  worked (stub, no Clerk id or agreements, tombstone written).
