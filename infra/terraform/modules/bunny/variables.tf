variable "project_id" {
  description = "GCP project whose Secret Manager receives the keys the apps need."
  type        = string
}

variable "environment" {
  description = "dev, prod, ... (used in names: heisreal-<environment>-...)."
  type        = string
}

variable "region" {
  description = "GCP region for the Secret Manager replicas (UK for GDPR)."
  type        = string
  default     = "europe-west2"

  validation {
    condition     = var.region == "europe-west2"
    error_message = "Data stays in the UK: region must be europe-west2 (London)."
  }
}

variable "storage_region" {
  description = "Bunny storage main region. Create-time only (a change replaces the zone and its files). UK is offered on the Standard tier."
  type        = string
  default     = "UK"

  validation {
    condition     = var.storage_region == "UK"
    error_message = "Images stay in the UK: storage_region must be UK (Bunny's London)."
  }
}

variable "stream_storage_zone" {
  description = "The storage zone Bunny made for the Stream library (its id and name), adopted with an import block in the root. null before the library exists."
  type = object({
    id   = number
    name = string
  })
  default = null
}

variable "stream_pullzone_id" {
  description = "The pull zone Bunny made for the Stream library (the library's pullzone attribute). A known value, so the zone and its token key are read at plan time: read through the library, any library change makes them unknown and writes a new version of the token key's secret (#106). In a new environment Bunny makes the zone only with the library: set this to 0 and apply; the library is created and the apply stops with \"stream_pullzone_id is not this Stream library's pull zone (N)\". Set it to N and apply again."
  type        = number
  nullable    = false
}

variable "stream_resolutions" {
  description = "Stream encoding resolutions. Each one adds stored output, so keep the set small."
  type        = set(string)
  default     = ["360p", "480p", "720p"]
}

variable "cdn_routing_zones" {
  description = "Continents the images pull zone serves from. EU + US are the cheapest (about £0.008 per GB); visitors elsewhere are served from the nearest of these."
  type        = set(string)
  default     = ["EU", "US"]
}

variable "token_auth" {
  description = <<-EOT
    Bunny token authentication (D52): signed, expiring links for the Stream
    player (stream_embed), Stream's CDN files incl. HLS and thumbnails
    (stream_cdn) and the images pull zone (images). Unsigned links get 403.
  EOT
  type = object({
    stream_embed = bool
    stream_cdn   = bool
    images       = bool
  })
  default = {
    stream_embed = true
    stream_cdn   = true
    images       = true
  }
}

variable "signing_key_readers" {
  description = "IAM members (e.g. serviceAccount:api-public-read@…) that may read the two token auth keys, and no other bunny-* secret."
  type        = set(string)
  default     = []
  validation {
    condition = alltrue([for m in var.signing_key_readers :
      can(regex("^serviceAccount:[a-z][a-z0-9-]{4,28}[a-z0-9]@${var.project_id}\\.iam\\.gserviceaccount\\.com$", m))
    ])
    error_message = "Only this project's service accounts (serviceAccount:<name>@<project>.iam.gserviceaccount.com) may read the signing keys; never allUsers, groups or people."
  }
}

variable "upload_key_readers" {
  description = "The service that signs uploads (D80: api-user only), as serviceAccount:api-user@<project>.iam.gserviceaccount.com: it may read the Stream library key and the images zone password, and no other bunny-* secret. Empty: no reader."
  type        = set(string)
  default     = []
  validation {
    condition     = alltrue([for m in var.upload_key_readers : m == "serviceAccount:api-user@${var.project_id}.iam.gserviceaccount.com"])
    error_message = "Only this project's api-user service account may read the upload keys (D80: api-user alone creates and signs uploads)."
  }
}

variable "storage_password_readers" {
  description = "Who may read the images zone's password, and no other bunny-* secret beyond stream_key_readers': the nightly housekeeping Job (to delete the folders of stories that are gone: erasure's queued pictures and abandoned drafts') and api-admin (an Admin's Delete removes the story's folder at once: DEL-1, Joel 2026-11-14), and in dev alone the dev-seed Job (each reset puts the dummy stories' pictures back), as serviceAccount:<name>@<project>.iam.gserviceaccount.com. Empty: no reader."
  type        = set(string)
  default     = []
  validation {
    condition     = alltrue([for m in var.storage_password_readers : var.project_id == "heisreal-dev" && m == "serviceAccount:dev-seed@heisreal-dev.iam.gserviceaccount.com" || contains(["serviceAccount:housekeeping@${var.project_id}.iam.gserviceaccount.com", "serviceAccount:api-admin@${var.project_id}.iam.gserviceaccount.com"], m)])
    error_message = "Only this project's housekeeping and api-admin service accounts, and dev's dev-seed, may read the images zone password on its own (api-user reads it through upload_key_readers)."
  }
}

variable "stream_key_readers" {
  description = "Who may read the Stream library key, and no other bunny-* secret through this grant: the nightly housekeeping Job (to list and delete orphaned story videos) and api-admin (an Admin's Delete removes the story's videos at once: DEL-1, Joel 2026-11-14), as serviceAccount:<name>@<project>.iam.gserviceaccount.com. Empty: no reader."
  type        = set(string)
  default     = []
  validation {
    condition     = alltrue([for m in var.stream_key_readers : contains(["serviceAccount:housekeeping@${var.project_id}.iam.gserviceaccount.com", "serviceAccount:api-admin@${var.project_id}.iam.gserviceaccount.com"], m)])
    error_message = "Only this project's housekeeping and api-admin service accounts may read the Stream library key on its own (api-user reads it through upload_key_readers)."
  }
}

variable "readonly_key_readers" {
  description = "Media ready: who may read the Stream library's read-only key (bunny-stream-readonly-key), and no other bunny-* secret through this grant: api-user (Bunny's webhook signatures) and media-worker (a video's facts), as serviceAccount:<name>@<project>.iam.gserviceaccount.com. Empty: no reader."
  type        = set(string)
  default     = []
  validation {
    condition = alltrue([for m in var.readonly_key_readers : contains([
      "serviceAccount:api-user@${var.project_id}.iam.gserviceaccount.com",
      "serviceAccount:media-worker@${var.project_id}.iam.gserviceaccount.com",
    ], m)])
    error_message = "Only this project's api-user and media-worker service accounts may read the read-only library key."
  }
}

variable "result_writer_readers" {
  description = "Audio picture videos and a video's own picture: the result writer, as serviceAccount:workflow@<project>.iam.gserviceaccount.com. It may read the Stream library key (it makes picture videos and signs the worker's one-hour upload pass), the images token key (10-minute links to a story's picture) and the sound zone's token key (2-minute links to one MP4 copy of an audio file), and no other bunny-* secret. Empty: no reader."
  type        = set(string)
  default     = []
  validation {
    condition     = alltrue([for m in var.result_writer_readers : m == "serviceAccount:workflow@${var.project_id}.iam.gserviceaccount.com"])
    error_message = "Only this project's workflow service account (the result writer) may read these through this grant; never the media worker."
  }
}

variable "stream_webhook_url" {
  description = "Media ready: where Bunny posts the library's video events (api-user's POST /v1/webhooks/bunny), an https URL. null: leave the library's setting as it is."
  type        = string
  default     = null
  validation {
    condition     = var.stream_webhook_url == null || can(regex("^https://[a-z0-9.-]+/v1/webhooks/bunny$", var.stream_webhook_url))
    error_message = "stream_webhook_url is api-user's https address ending /v1/webhooks/bunny."
  }
}
