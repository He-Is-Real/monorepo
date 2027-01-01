variable "project_id" {
  type = string
}

variable "environment" {
  description = "dev, prod, ..."
  type        = string
}

variable "region" {
  description = "Region for every regional resource. London only (UK data; D119's interim guard)."
  type        = string
  default     = "europe-west2"

  validation {
    condition     = var.region == "europe-west2"
    error_message = "Data stays in the UK: region must be europe-west2 (London)."
  }
}

variable "network_cidrs" {
  # The run subnet holds every Cloud Run service's and job's instances (Direct VPC egress). Cloud
  # Run takes addresses in blocks of 16, keeps them for a while after instances stop, and needs
  # room for old and new revisions side by side during a deploy, so /26 (64) ran out when a deploy
  # updated three services and two jobs at once (2026-10-31). /24 gives 256. Grow it only by
  # widening the same base address (an in-place expansion); shrinking would replace the subnet.
  # The SurrealDB NetworkPolicy (overlay settings.env RUN_SUBNET_CIDR) must already cover the new
  # range before any service starts in it.
  description = "Address plan. The run subnet is /24 (Cloud Run Direct VPC egress; at least /26)."
  type = object({
    gke      = string
    pods     = string
    services = string
    run      = string
  })
  default = {
    gke      = "10.10.0.0/20"
    pods     = "10.20.0.0/17"
    services = "10.30.0.0/22"
    run      = "10.10.16.0/24"
  }
}

variable "cluster_dns_domain" {
  description = "Additive VPC-scope DNS domain: cluster Services resolve as <svc>.<ns>.svc.<domain> anywhere in the VPC (lets Cloud Run reach SurrealDB without a load balancer). Autopilot: creation-time only."
  type        = string
}

variable "deletion_protection" {
  description = "Protect the GKE cluster from terraform destroy."
  type        = bool
  default     = true
}

variable "run_deletion_protection" {
  description = "Protect the Cloud Run services from terraform destroy. Set to false and apply before replacing a service (e.g. a rename): the provider refuses to delete a protected one."
  type        = bool
  default     = true
}

variable "ci_snapshot_pusher_email" {
  description = "Service account the snapshot workflow uses to push to apps-scratch (from the bootstrap root)."
  type        = string
}

variable "ci_image_pusher_email" {
  description = "Service account CI uses to push images (from the bootstrap root)."
  type        = string
}

variable "surreal_secret_names" {
  description = "Secret Manager secrets holding SurrealDB passwords: root, one per service login (D13 B service records) and the migrator/backup system users."
  type        = list(string)
  default = [
    "surreal-root-password",
    "surreal-api-public-read-password",
    "surreal-api-user-password",
    "surreal-api-admin-password",
    "surreal-workflow-password",
    "surreal-housekeeping-password",
    "surreal-backup-password",
    "surreal-migrator-password",
  ]
}

variable "secret_rotation" {
  description = "Bump to rotate the SurrealDB service, migrator and backup passwords; the init Job then rewrites the service login hashes and system users on its next run (see infra/k8s/surrealdb/README.md)."
  type        = number
  default     = 1
}

variable "website_key_rotation" {
  description = "Bump to rotate the website key web's server sends to api-public-read (rate limits, RL-8; secrets.tf)."
  type        = number
  default     = 1
}

variable "log_hmac_rotation" {
  description = "Bump to make new log HMAC keys (log-hmac, log-search-hmac; secrets.tf), together with a new hash prefix in libs/logging."
  type        = number
  default     = 1
}

variable "axiom_dataset" {
  description = "The Axiom dataset every log entry also goes to (LG-3; heisreal-dev, heisreal-prod; secrets.tf). null: logs go to stdout and Cloud Logging only."
  type        = string
  default     = null

  validation {
    condition     = var.axiom_dataset == null || can(regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", var.axiom_dataset))
    error_message = "An Axiom dataset name: letters, digits, '.', '_' and '-'."
  }
}

variable "axiom_traces_dataset" {
  description = "The Axiom dataset OpenTelemetry spans go to (LG-15; made in the axiom root), set beside AXIOM_DATASET."
  type        = string
  default     = "heisreal-traces"

  validation {
    condition     = can(regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", var.axiom_traces_dataset))
    error_message = "An Axiom dataset name: letters, digits, '.', '_' and '-'."
  }
}

variable "axiom_domain" {
  description = "The Axiom edge deployment the dataset lives in (EU Central 1 on the free plan)."
  type        = string
  default     = "eu-central-1.aws.edge.axiom.co"
}

variable "root_secret_rotation" {
  description = "Bump to rotate the SurrealDB root password. SurrealDB only reads it on first start, so an existing database must be told with the previous version: see infra/k8s/surrealdb/README.md 'Rotating passwords'."
  type        = number
  default     = 1
}

variable "images" {
  description = "Service -> image by digest (resolved by the live root). A missing service runs Google's placeholder hello image."
  type        = map(string)
  default     = {}
}

variable "api_public_read_max_instances" {
  description = "Scale-up cap for api-public-read on Cloud Run."
  type        = number
  default     = 2
}

variable "api_public_read_public" {
  description = "Allow unauthenticated calls to api-public-read (Cloud Run skips the invoker check; D31). Public since 0.9."
  type        = bool
  default     = false
}

variable "api_public_read_media" {
  description = <<-EOT
    D52: what api-public-read needs to sign Bunny media links. Identifiers only;
    the keys stay in the bunny-* secrets named here, which the bunny root
    creates and lets api-public-read read. null = signing off (media URLs are
    null). Set it only after the bunny root has applied: a revision that can't
    read its keys doesn't start.
  EOT
  type = object({
    stream_library_id       = string
    stream_cdn_hostname     = string
    images_cdn_hostname     = string
    stream_token_key_secret = optional(string, "bunny-stream-token-key")
    images_token_key_secret = optional(string, "bunny-images-token-key")
  })
  default = null
  validation {
    condition = var.api_public_read_media == null || (
      can(regex("^[0-9]{1,12}$", var.api_public_read_media.stream_library_id)) &&
      can(regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$", var.api_public_read_media.stream_cdn_hostname)) &&
      can(regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$", var.api_public_read_media.images_cdn_hostname)) &&
      can(regex("^bunny-[a-z0-9-]+$", var.api_public_read_media.stream_token_key_secret)) &&
      can(regex("^bunny-[a-z0-9-]+$", var.api_public_read_media.images_token_key_secret))
    )
    error_message = "api_public_read_media: a numeric library id, bare hostnames, and bunny-* secret names."
  }
}

variable "api_user_media_signing" {
  description = <<-EOT
    Hearts (M2): api-user signs the media links on the story cards of a person's
    favourites, with the same settings and keys as api-public-read
    (api_public_read_media, which must be set). The bunny root must already let
    api-user read the two token auth keys (signing_key_readers): a revision that
    can't read them doesn't start. false = api-user's cards carry no media links.
  EOT
  type        = bool
  default     = false
  validation {
    condition     = !var.api_user_media_signing || var.api_public_read_media != null
    error_message = "api_user_media_signing needs api_public_read_media (the identifiers and secret names it reuses)."
  }
}

variable "api_admin_media_signing" {
  description = <<-EOT
    Moderation (M3 plan PR 1): api-admin signs one-hour player and picture links
    for stories waiting for review, with the same settings and keys as
    api-public-read (api_public_read_media, which must be set). The bunny root
    must already let api-admin read the two token auth keys
    (signing_key_readers): a revision that can't read them doesn't start.
    false = moderators' pages carry no media links.
  EOT
  type        = bool
  default     = false
  validation {
    condition     = !var.api_admin_media_signing || var.api_public_read_media != null
    error_message = "api_admin_media_signing needs api_public_read_media (the identifiers and secret names it reuses)."
  }
}

variable "api_admin_story_deletes" {
  description = <<-EOT
    An Admin's Delete (DEL-1, Joel 2026-11-14): api-admin deletes the story's
    videos at Bunny Stream and its picture folder in the images zone at once, with
    the library key (bunny-stream-api-key) and the zone password
    (bunny-storage-password), named here, never their values. Reuses the library
    in api_public_read_media and the zone in api_user_image_uploads (both must be
    set). The bunny root must already let api-admin read those two secrets
    (stream_key_readers, storage_password_readers): a revision that can't read
    them doesn't start. false = the files wait for the nightly clean-up.
  EOT
  type        = bool
  default     = false
  validation {
    condition     = !var.api_admin_story_deletes || (var.api_public_read_media != null && var.api_user_image_uploads != null)
    error_message = "api_admin_story_deletes needs api_public_read_media (the Stream library id) and api_user_image_uploads (the images zone)."
  }
}

variable "api_user_uploads" {
  description = <<-EOT
    Video and audio uploads (M2 plan PR 7): api-user creates each story's Bunny
    Stream video, signs the browser's TUS upload for it and deletes replaced ones,
    with the library key in the bunny-stream-api-key secret (named here, never its
    value) and the library in api_public_read_media (which must be set). The bunny
    root must already let api-user read that secret (upload_key_readers): a
    revision that can't read it doesn't start. false = RequestUpload answers 503.
  EOT
  type        = bool
  default     = false
  validation {
    condition     = !var.api_user_uploads || var.api_public_read_media != null
    error_message = "api_user_uploads needs api_public_read_media (the Stream library id)."
  }
}

variable "api_user_image_uploads" {
  description = <<-EOT
    Image uploads (M2 plan PR 10): api-user signs the browser's S3 presigned PUT
    to the images storage zone for a path it picked, with the zone password in
    the bunny-storage-password secret (named here, never its value). Identifiers
    only: the zone name (also the S3 access key id), its S3 host and SigV4 region
    (`tf.sh bunny output bunny`: storage_zone_name, storage_s3_hostname). The bunny
    root must already let api-user read that secret (upload_key_readers): a
    revision that can't read it doesn't start. null = image uploads answer 503.
  EOT
  type = object({
    storage_zone    = string
    s3_host         = string
    s3_region       = string
    password_secret = optional(string, "bunny-storage-password")
  })
  default = null
  validation {
    condition = var.api_user_image_uploads == null || (
      can(regex("^[a-z0-9-]{1,64}$", var.api_user_image_uploads.storage_zone)) &&
      can(regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$", var.api_user_image_uploads.s3_host)) &&
      can(regex("^[a-z0-9-]{1,32}$", var.api_user_image_uploads.s3_region)) &&
      can(regex("^bunny-[a-z0-9-]+$", var.api_user_image_uploads.password_secret))
    )
    error_message = "api_user_image_uploads: a zone name, a bare S3 hostname, a region name and a bunny-* secret name."
  }
}

variable "site_videos" {
  description = <<-EOT
    Site videos (not stories) api-public-read signs player links for, by key: the
    Bunny Stream video GUID in the library's `site-assets` collection, uploaded with
    tools/scripts/site-asset-upload.mjs. Only the keys api-public-read knows
    (founder-intro, next-steps); each becomes SITE_VIDEO_<KEY>. Needs api_public_read_media
    (the same library and key). Empty = the pages show their placeholders.
  EOT
  type        = map(string)
  default     = {}
  validation {
    condition = alltrue([for k, guid in var.site_videos :
      contains(["founder-intro", "next-steps"], k) &&
      can(regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", guid))
    ])
    error_message = "site_videos: keys api-public-read knows (founder-intro, next-steps) and lowercase Bunny video GUIDs."
  }
  validation {
    condition     = length(var.site_videos) == 0 || var.api_public_read_media != null
    error_message = "site_videos needs api_public_read_media (the library and key that sign them)."
  }
}

variable "api_public_read_invokers" {
  description = "Members allowed to call api-public-read when it isn't public (e.g. user:someone@heisreal.today)."
  type        = list(string)
  default     = []
}

variable "signed_in_apis_max_instances" {
  description = "Scale-up cap for api-user and api-admin on Cloud Run (each)."
  type        = number
  default     = 2
}

variable "signed_in_apis_public" {
  description = "Allow unauthenticated calls to api-user and api-admin at the Cloud Run layer (the invoker check is skipped; the apps still require a Clerk session token on every route but /health). The browser calls them directly (D31), so they need it to be reachable."
  type        = bool
  default     = false
}

variable "signed_in_apis_invokers" {
  description = "Members allowed to call api-user and api-admin when they aren't public."
  type        = list(string)
  default     = []
}

variable "clerk_issuer" {
  description = "The Clerk instance's Frontend API origin, its session tokens' iss (api-user and api-admin's CLERK_ISSUER)."
  type        = string
  validation {
    condition     = can(regex("^https://[a-z0-9.-]+$", var.clerk_issuer))
    error_message = "clerk_issuer is the Clerk instance's https origin, without a path."
  }
}

variable "clerk_jwt_public_key" {
  description = "Clerk's PEM public key, the same one SurrealDB pins (cluster root's clerk.auto.tfvars). api-user and api-admin verify session tokens with it (CLERK_JWT_PUBLIC_KEY)."
  type        = string
  validation {
    condition = (
      startswith(trimspace(var.clerk_jwt_public_key), "-----BEGIN PUBLIC KEY-----") &&
      endswith(trimspace(var.clerk_jwt_public_key), "-----END PUBLIC KEY-----") &&
      !strcontains(var.clerk_jwt_public_key, "PRIVATE")
    )
    error_message = "clerk_jwt_public_key must be a PEM public key (-----BEGIN PUBLIC KEY-----)."
  }
}

variable "web_max_instances" {
  description = "Scale-up cap for web on Cloud Run."
  type        = number
  default     = 2
}

variable "web_public" {
  description = "Allow unauthenticated visits to web (Cloud Run skips the invoker check). Public since 0.9."
  type        = bool
  default     = false
}

variable "web_invokers" {
  description = "Members allowed to call web when it isn't public (browse with `gcloud run services proxy web`)."
  type        = list(string)
  default     = []
}

variable "clerk_publishable_key" {
  description = "The Clerk instance's publishable key (public; D32: web passes it to the browser). Empty = no sign-in control."
  type        = string
  default     = ""
  validation {
    condition     = var.clerk_publishable_key == "" || can(regex("^pk_(test|live)_[A-Za-z0-9]+$", var.clerk_publishable_key))
    error_message = "clerk_publishable_key must be a Clerk publishable key (pk_test_… or pk_live_…), never a secret key."
  }
}

variable "web_donations" {
  description = <<-EOT
    Stripe's Buy Buttons on /donate (Joel, 2026-10-29): the publishable key, the two buttons' IDs
    (made in the Stripe Dashboard from the stripe root's Payment Links) and the donor portal's
    login page (`tf.sh stripe output stripe`). All public by design. web shows the buttons only
    when the key and both IDs are set; otherwise its "giving isn't open yet" placeholder.
  EOT
  type = object({
    stripe_publishable_key = optional(string, "")
    one_off_button_id      = optional(string, "")
    monthly_button_id      = optional(string, "")
    donor_portal_url       = optional(string, "")
  })
  default  = {}
  nullable = false
  validation {
    condition     = var.web_donations.stripe_publishable_key == "" || can(regex("^pk_(test|live)_[A-Za-z0-9]+$", var.web_donations.stripe_publishable_key))
    error_message = "web_donations.stripe_publishable_key must be a Stripe publishable key (pk_test_… or pk_live_…), never a secret or restricted key."
  }
  validation {
    condition     = !startswith(var.web_donations.stripe_publishable_key, "pk_live_") || var.project_id != "heisreal-dev"
    error_message = "Dev takes no real money: web_donations needs Stripe's sandbox (pk_test_…) in heisreal-dev."
  }
  validation {
    condition = alltrue([for id in [var.web_donations.one_off_button_id, var.web_donations.monthly_button_id] :
    id == "" || can(regex("^buy_btn_[A-Za-z0-9]+$", id))])
    error_message = "The button IDs are Stripe Buy Button IDs (buy_btn_…)."
  }
  validation {
    condition     = var.web_donations.donor_portal_url == "" || can(regex("^https://billing\\.stripe\\.com/p/login/[A-Za-z0-9_]+$", var.web_donations.donor_portal_url))
    error_message = "donor_portal_url is Stripe's portal login page (https://billing.stripe.com/p/login/…)."
  }
}

variable "web_origins" {
  description = "web's origins (its Cloud Run URLs), allowed to call the APIs from the browser (CORS, D31) and, on api-user and api-admin, the allowed azp of Clerk session tokens. Passed in rather than read from the service, which would be a dependency cycle."
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for o in var.web_origins : can(regex("^https://[a-z0-9.-]+$", o))])
    error_message = "web_origins are https origins without a path."
  }
}

variable "web_indexing" {
  description = "Invite search engines in (web's INDEXING=allow: no noindex, robots.txt allows crawling, /sitemap.xml exists). An explicit opt-in for Go live; off = noindex everywhere. Refused in dev."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.web_indexing || var.project_id != "heisreal-dev"
    error_message = "web_indexing can't be turned on in dev (project heisreal-dev): dev holds dummy data and must stay out of search engines."
  }
  validation {
    condition     = !var.web_indexing || var.web_site_url != ""
    error_message = "web_indexing needs web_site_url (the canonical origin for URLs and the sitemap)."
  }
}

variable "web_site_url" {
  description = "web's public origin (canonical URLs, Open Graph, sitemap), e.g. https://www.heisreal.today. Empty: none, so no absolute URLs and no indexing."
  type        = string
  default     = ""
  # A DNS name whose last label starts with a letter (no IPs, ports, paths or trailing dot): the
  # same rule as web's siteUrl() (apps/web/src/lib/config.ts), so web never ignores it.
  validation {
    condition = var.web_site_url == "" || (
      length(var.web_site_url) <= 261 &&
      can(regex("^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$", var.web_site_url))
    )
    error_message = "web_site_url is an https origin with a DNS host name (no path, port, IP or trailing slash), or empty."
  }
}

variable "backup_retention_days" {
  description = "Delete database backups after this many days. The bucket's 7-day soft delete comes on top (backups.tf)."
  type        = number
  default     = 23
}

variable "dev_seed" {
  description = "D49: the dev-seed Cloud Run Job that resets dev to the D47 dummy dataset, its service account and its database password (surreal-dev-seed-password; the cluster root's dev_seed_login creates the user). Dev only: refused unless the project is heisreal-dev."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.dev_seed || var.project_id == "heisreal-dev"
    error_message = "dev_seed (D49) can only be set in dev (project heisreal-dev)."
  }
}

variable "housekeeping" {
  description = "The nightly housekeeping Cloud Run Job and its Cloud Scheduler trigger (housekeeping.tf): cron schedule (Europe/London time), media_resend_schedule (the second trigger, only the media resend; needs media_ready), dry_run (only log what it would delete, or resend) and max_deletions (per chore per run). null: none. Needs api_public_read_media (the Stream library)."
  type = object({
    # The database backup runs an hour before, at 02:30 London time
    # (infra/k8s/surrealdb/base/backup-cronjob.yaml). Move both together.
    schedule = optional(string, "30 3 * * *")
    # The hour is a London-clock rule worked out in code: RESEND_HOUR_LONDON in
    # libs/logging/src/london-evening.ts. Change both together.
    media_resend_schedule = optional(string, "0 18 * * *")
    dry_run               = optional(bool, true)
    max_deletions         = optional(number, 50)
  })
  default = null
  validation {
    condition     = var.housekeeping == null || (try(var.housekeeping.max_deletions >= 1 && var.housekeeping.max_deletions <= 500 && floor(var.housekeeping.max_deletions) == var.housekeeping.max_deletions, false))
    error_message = "housekeeping.max_deletions must be a whole number from 1 to 500."
  }
}

variable "ci_dev_seeder_email" {
  description = "D50: the CI identity (bootstrap root, ci-dev-seeder) allowed to start the dev-seed Job and watch its executions. Empty: none yet (bootstrap not applied)."
  type        = string
  default     = ""
}

variable "ci_dev_tester_email" {
  description = "The CI identity (bootstrap root, ci-dev-tester) allowed to read the staff test accounts' addresses (test_staff.tf). Empty: none yet (bootstrap not applied)."
  type        = string
  default     = ""
}

variable "test_staff_rotation" {
  description = "Bump to change both staff test accounts' addresses (test_staff.tf)."
  type        = number
  default     = 1
}

variable "media_ready" {
  description = <<-EOT
    Media ready (M2 plan item 13; D78, D126; media-worker-final.html): the media-jobs and
    transcribe-jobs topics (London only) and the worker's two subscriptions (TC9), the media-worker identity, the result writer on Cloud Run
    (apps/workflow; only media-worker may call it) and api-user's Bunny webhook (media.tf). worker_impersonators:
    the people who may act as media-worker with their own gcloud login (D126), as user:<email>.
    readonly_key_secret: the Secret Manager secret holding Bunny's read-only library key (the bunny
    root makes it and lets api-user read it), which api-user checks Bunny's signatures with. Needs
    api_public_read_media (the Stream library id). sound_cdn_hostname: the bunny root's sound zone
    (default heisreal-<environment>-sound.b-cdn.net, as the bunny module names it). null: none of
    it; the webhook answers 503.
  EOT
  type = object({
    worker_impersonators = list(string)
    readonly_key_secret  = optional(string, "bunny-stream-readonly-key")
    # Joel, 2026-11-08: the bunny root's sound zone (its sound_cdn_hostname output) and its
    # token key's secret, with which the result writer signs the worker's 2-minute sound links.
    sound_cdn_hostname     = optional(string)
    sound_token_key_secret = optional(string, "bunny-sound-token-key")
  })
  default = null
  validation {
    condition = var.media_ready == null || alltrue([for m in var.media_ready.worker_impersonators :
      can(regex("^user:[a-z0-9._%+-]+@heisreal\\.today$", m))
    ])
    error_message = "media_ready.worker_impersonators: people of the organisation only (user:<name>@heisreal.today); never service accounts, groups, allUsers or outside accounts."
  }
  validation {
    condition     = var.media_ready == null || can(regex("^bunny-[a-z0-9-]+$", var.media_ready.readonly_key_secret))
    error_message = "media_ready.readonly_key_secret is a bunny-* secret name."
  }
  validation {
    condition = var.media_ready == null || (
      can(regex("^[a-z0-9-]+(\\.[a-z0-9-]+)+$", coalesce(var.media_ready.sound_cdn_hostname, "unset.example"))) &&
      can(regex("^bunny-[a-z0-9-]+$", var.media_ready.sound_token_key_secret))
    )
    error_message = "media_ready.sound_cdn_hostname is a hostname and sound_token_key_secret a bunny-* secret name."
  }
  validation {
    condition     = var.media_ready == null || var.api_public_read_media != null
    error_message = "media_ready needs api_public_read_media (the Stream library id api-user checks webhooks against)."
  }
}

variable "ai_check" {
  description = "The AI check's switch (ai_check.tf). off: no story is sent to the AI. test-stories: only the private test stories are. all: every story sent for review is. Anything but off needs the owner's answer on what the AI may be sent, and all needs the consent and privacy texts that name it published there."
  type        = string
  default     = "off"
  validation {
    condition     = contains(["off", "test-stories", "all"], var.ai_check)
    error_message = "ai_check is off, test-stories or all."
  }
  validation {
    condition     = var.ai_check == "off" || var.media_ready != null
    error_message = "ai_check needs media_ready (the workflow service makes the ratings)."
  }
}

variable "worker_identity" {
  description = <<-EOT
    The media worker's own identity (W1-A; Joel, 2026-11-08; worker_identity.tf): our certificate
    authority (a Cloud KMS key in London), Google's workload identity pool trusting it, the
    cert-signer service (renewals) and the worker-enrol service (first certificates; CWA-4,
    WES-1) on Cloud Run. machines: the machines that may hold a certificate and act as
    media-worker, name => { public_key, address } (take one out to cancel that machine; CWA-20).
    public_key: the machine key a church machine made for itself, as its screen shows it (base64
    of the DER SubjectPublicKeyInfo, EC P-256); only a machine with one may enrol itself through
    worker-enrol (CWA-23), and it is added only after matching the machine's screen (CWA-8q).
    null: the machine is enrolled by hand (`tools/scripts/worker-identity.sh enrol`). address:
    the machine's private tunnel address (the remote shell; unused here).
    certificate_lifetime_hours: how long each certificate lasts (default 24; machines renew every
    6, CWA-8b). ca_certificate: the authority's certificate (public PEM,
    `tools/scripts/worker-identity.sh ca`); null until made, which creates only the key.
    enrol_open: whether worker-enrol takes requests from the internet (default true); false
    closes the door when it is flooded (WES-5; docs/runbooks/worker-os.md, "Enrolment"). Needs
    media_ready (the media-worker account). null: none of it.
  EOT
  type = object({
    machines = map(object({
      public_key = optional(string)
      address    = optional(string)
    }))
    certificate_lifetime_hours = optional(number, 24)
    ca_certificate             = optional(string)
    enrol_open                 = optional(bool, true)
  })
  default = null
  validation {
    condition = var.worker_identity == null || alltrue([for m, _ in var.worker_identity.machines :
      can(regex("^[a-z][a-z0-9-]{0,28}[a-z0-9]$", m))
    ])
    error_message = "worker_identity.machines: lower-case names of 2 to 30 letters, digits and hyphens."
  }
  validation {
    # Exactly an EC P-256 key in the form the machine's screen shows (the OpenTofu line it prints).
    condition = var.worker_identity == null || alltrue([for m in values(var.worker_identity.machines) :
      m.public_key == null || can(regex("^MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE[A-Za-z0-9+/]{86}==$", m.public_key))
    ])
    error_message = "worker_identity.machines[*].public_key is the machine's EC P-256 public key as its screen shows it (124 characters starting MFkw)."
  }
  validation {
    condition = var.worker_identity == null || try(
      var.worker_identity.certificate_lifetime_hours >= 1 &&
      var.worker_identity.certificate_lifetime_hours <= 720 &&
      floor(var.worker_identity.certificate_lifetime_hours) == var.worker_identity.certificate_lifetime_hours,
    false)
    error_message = "worker_identity.certificate_lifetime_hours is a whole number of hours from 1 to 720 (30 days)."
  }
  validation {
    condition = var.worker_identity == null || try(var.worker_identity.ca_certificate == null, true) || can(regex(
      "^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n?$", var.worker_identity.ca_certificate
    ))
    error_message = "worker_identity.ca_certificate is one PEM certificate (public; never a key)."
  }
  validation {
    condition     = var.worker_identity == null || var.media_ready != null
    error_message = "worker_identity needs media_ready (the media-worker account it signs in as)."
  }
}

variable "shell_signer" {
  description = <<-EOT
    A shell on the worker machines (CWA-21, CWA-5 B; shell_signer.tf): the shell-ca Cloud KMS key
    and the shell-signer service that signs 10-minute shell certificates with it. callers: the
    Google accounts (emails) that may have one: each gets run.invoker on the service, and the
    service checks the same list. Needs worker_identity (its key ring). null: none of it.
  EOT
  type = object({
    callers = list(string)
  })
  default = null
  validation {
    condition = var.shell_signer == null || alltrue([for e in try(var.shell_signer.callers, []) :
      can(regex("^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$", e))
    ])
    error_message = "shell_signer.callers: lower-case email addresses."
  }
  validation {
    condition     = var.shell_signer == null || var.worker_identity != null
    error_message = "shell_signer needs worker_identity (its KMS key ring)."
  }
}
