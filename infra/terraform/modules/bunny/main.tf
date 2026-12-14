# Bunny.net media for one environment (stack decision: Stream for video and
# audio, Storage + CDN for images). No custom hostnames.
#
# STATE HOLDS SECRETS here, and only here (approved exception, see AGENTS.md):
# the provider stores the library keys (api_key, api_key_readonly), the zone
# passwords (password, password_readonly) and the pull zones' token_auth_key
# (the images zone, and the Stream zone through data.bunnynet_pullzone.stream)
# as computed attributes, with no write-only alternative. The state prefix is
# readable by developers only (modules/bootstrap/state.tf).
#
# Uploads never pass through our services (decided 2026-10-21, implemented in
# M2): api-user creates the Stream video and signs a TUS upload, and signs S3
# presigned PUTs for images. The keys it needs are copied into Secret Manager
# (secrets.tf).

locals {
  name = "heisreal-${var.environment}"
}

# --- Stream: video and audio testimonies -------------------------------------
# Every paid or AI feature is set explicitly, so a dashboard change shows up as
# drift in the next plan. Not in the provider (v0.19): automatic chapters and
# moments; both are off by default and, per Bunny, enabling either turns on
# transcribing, which this resource would then show as drift.
resource "bunnynet_stream_library" "media" {
  name = "${local.name}-media"

  # Encoding: free tier, x264 only, a small resolution ladder.
  encoding_tier = "Free"
  jit_encoding  = false # premium only
  output_codecs = ["x264"]
  resolutions   = var.stream_resolutions
  # C1 (Joel, 2026-11-06): Bunny also stores an MP4 file per encoded resolution
  # (<video id>/play_<height>p.mp4, up to 1080p), so "Download my data" can give
  # people their video as a file to keep (GDPR Art 20, portability). Costs
  # storage at Bunny (Frankfurt). Only videos encoded after it's applied
  # get MP4s. Anyone allowed to watch a video can fetch its MP4 with the
  # player's token, but it's the same video they can already watch.
  mp4_fallback_enabled = true
  # Joel, 2026-11-17: Bunny keeps each video's original upload (as the
  # browser sent it), for later social media processing. Nothing uses it yet.
  # It is stored with the video (Frankfurt) and goes when the video is
  # deleted. Only videos uploaded after it's applied keep one. Early play stays
  # off: it would serve the original to viewers.
  original_files_keep               = true
  multi_audio_track_support_enabled = false
  early_play_enabled                = false # also exposes originals via the CDN

  # No AI features: we transcribe ourselves later and upload captions.
  transcribing_enabled                   = false
  transcribing_smart_title_enabled       = false
  transcribing_smart_description_enabled = false
  content_tagging_enabled                = false

  # Security: no domain yet, so no referrer lists. The embed player is how
  # videos are watched, so direct play URLs (Bunny's /play page) are off. Token
  # auth guards every file: the player needs a signed embed URL (view
  # token) and every CDN file, HLS, thumbnails and MP4s included, a signed,
  # expiring URL (CDN token). The player signs its own HLS requests. Both use
  # the Stream pull zone's key (secrets.tf), which api-public-read signs with.
  # Requests without a Referer header are allowed (Joel 2026-11-06):
  # "Download my data" links are opened from the file, pasted into an address
  # bar or a download tool, which send none, and Bunny refuses those with 403
  # (Bunny's docs, "MP4 downloads"). With no referrer list, the block only
  # stopped requests that leave the header out, which anyone can add, so an
  # unsigned or expired link is still refused.
  direct_play_enabled                = false
  direct_url_file_access_blocked     = false
  view_token_authentication_required = var.token_auth.stream_embed
  cdn_token_authentication_required  = var.token_auth.stream_cdn
  drm_mediacage_basic_enabled        = false

  # Player, matched to the site theme (apps/web/src/app/global.css). Every visual setting is
  # explicit, so a dashboard change shows up as drift. The player is dark in both site themes,
  # like the design's player: it's a frame from Bunny's domain, and Bunny has no theme option
  # (no URL parameter), so it can't follow the site's light/dark switch. What each setting
  # does: docs/runbooks/media.md, "The Stream player".
  player_version       = 2         # Bunny's current player (media-chrome), which player-head.html targets
  player_primary_color = "#4e9ba0" # brand teal: progress bar, volume, large play button
  # The site's font (DM Sans) isn't one of Bunny's eight; Inter is the closest. Bunny serves it
  # from its own font CDN (fonts.bunny.net), which the player loads anyway.
  player_font_family = "inter"
  # Captions sit on the video, so they don't change with the site theme: white on opaque black
  # is the most readable on any picture (21:1). 20 px is Bunny's default.
  player_captions_font_color       = "#ffffff"
  player_captions_background_color = "#000000"
  player_captions_font_size        = 20
  player_language                  = "en"
  # Bunny's defaults without AirPlay (no Apple-specific technology). A set: Bunny draws them in
  # its own fixed order. No Chromecast, no rewind/fast-forward (the progress bar seeks).
  player_controls = [
    "play-large", "play", "progress", "current-time", "duration", "mute",
    "volume", "captions", "settings", "pip", "fullscreen",
  ]
  player_watchtime_heatmap_enabled = false
  # No watermark: none is uploaded (only Bunny's API can), and these only place one.
  watermark_position_left = 0
  watermark_position_top  = 0
  watermark_width         = 0
  watermark_height        = 0
  vast_tag_url            = "" # no adverts
  # 44 px touch targets (AGENTS.md), an opaque background, the site's focus ring and the large
  # play button's icon colour: CSS in the player's <head> (Bunny's "Custom HTML" setting).
  # CSS only: no script, imports or external URLs.
  player_custom_head = trimspace(file("${path.module}/player-head.html"))

  # Media ready (M2 plan item 13): Bunny posts each video's "finished" and "failed" (and other
  # events, which api-user ignores) here, signed with the read-only key (secrets.tf).
  webhook_url = var.stream_webhook_url
}

# Site assets: videos that are part of the site itself (the founder's introduction on About),
# kept apart from story videos in their own collection. Story videos never go in it. Uploaded with
# tools/scripts/site-asset-upload.mjs; api-public-read signs them by a fixed list of keys
# (SITE_VIDEO_* in the gcp root). Same library, so the same player, encoding and token auth.
# Non-video site assets (images and the like) go under the `site-assets/` path in the images
# storage zone below: a naming rule only (Edge Storage folders are implicit), behind the same
# signed pull zone. prevent_destroy, like the Stream storage zone: destroying the collection
# deletes every video in it.
resource "bunnynet_stream_collection" "site_assets" {
  library = bunnynet_stream_library.media.id
  name    = "site-assets"

  lifecycle {
    prevent_destroy = true
  }
}

# The storage zone Bunny made for the library, where its videos live. Bunny sets
# Stream storage's main region (Frankfurt, EU) and it can't be chosen: neither
# Bunny's create-library API nor the provider can set it. Joel
# (2026-10-25): Frankfurt is accepted since London isn't possible; no
# replication, so no copy in London or anywhere else. We declare it anyway
# so where the videos live is written down and any change shows up as drift.
# Adopted by the root's import block (it exists only once the library does).
# Replication regions can never be removed again and cost extra per region.
resource "bunnynet_storage_zone" "stream" {
  count = var.stream_storage_zone == null ? 0 : 1

  name                = var.stream_storage_zone.name
  region              = "DE"
  zone_tier           = "Standard"
  type                = "Standard"
  replication_regions = []

  lifecycle {
    # Destroying it deletes every video in the library.
    prevent_destroy = true
    precondition {
      condition     = tostring(var.stream_storage_zone.id) == tostring(bunnynet_stream_library.media.storage_zone)
      error_message = "stream_storage_zone must be the library's own storage zone (bunnynet_stream_library.media.storage_zone)."
    }
  }
}

# --- Sound links for the media worker -------------------------------------
# Audio picture videos (Joel, 2026-11-08: "per file links", "single file links on a need to use
# basis"): the worker on Joel's machine reads an audio file's sound through a link the result
# writer signs for that one MP4 copy, for 2 minutes, when the worker is about to download it. This
# pull zone serves the library's own storage zone (Frankfurt) with token authentication and
# NO cache: every request reads the stored file, so a recording replaced through its upload link
# (same video id) is never served as the old copy, which Bunny's Stream CDN keeps for up to 30 days
# (audio-picture-video.html section 2). EU edges only, so the bytes stay in Europe. Its token key
# goes to Secret Manager for the result writer only (secrets.tf); nobody else signs these links.
resource "bunnynet_pullzone" "sound" {
  count = var.stream_storage_zone == null ? 0 : 1

  name = "${local.name}-sound" # served at https://<name>.b-cdn.net

  origin {
    type        = "StorageZone"
    storagezone = bunnynet_storage_zone.stream[0].id
  }

  routing {
    tier  = "Standard"
    zones = ["EU"]
  }

  # No copies anywhere between the worker and the stored file.
  cache_enabled                 = false
  cache_expiration_time         = 0
  cache_expiration_time_browser = 0
  cache_errors                  = false
  cache_chunked                 = false
  originshield_enabled          = false
  permacache_storagezone        = 0

  # Nothing that costs extra.
  optimizer_enabled   = false
  websockets_enabled  = false
  log_forward_enabled = false
  log_storage_enabled = false

  # Logs (Bunny's dashboard statistics) without visitor IPs.
  log_enabled          = true
  log_anonymized       = true
  log_anonymized_style = "Drop"

  block_root_path     = true # no directory-style requests
  block_post_requests = true
  block_no_referer    = false # the worker sends no referrer
  tls_support         = []    # TLS 1.2+ only

  # Every request needs a link the result writer signed. No IP binding: the writer can't know
  # the address Joel's machine (later the church's) reaches Bunny from.
  token_auth_enabled       = true
  token_auth_ip_validation = false
}

# --- Storage + CDN: images ----------------------------------------------------
# Standard (HDD) tier: the cheapest, and the only tier that can be primaried in
# London (Edge/SSD zones are always primaried in Frankfurt). S3-compatible, so
# api-user can sign presigned uploads; type, tier and region are create-time
# only. One region: replication regions can never be removed again.
resource "bunnynet_storage_zone" "images" {
  # Not "-images": Bunny still reserves that name from the deleted first account
  # (2026-10-25). The pull zone below keeps "-images", so the CDN host is unchanged.
  name                = "${local.name}-image-store"
  region              = var.storage_region
  zone_tier           = "Standard"
  type                = "S3"
  replication_regions = []
  rewrite_404_to_200  = false
}

resource "bunnynet_pullzone" "images" {
  name = "${local.name}-images" # served at https://<name>.b-cdn.net

  origin {
    type        = "StorageZone"
    storagezone = bunnynet_storage_zone.images.id
  }

  routing {
    tier  = "Standard"
    zones = var.cdn_routing_zones
  }

  # Nothing that costs extra.
  optimizer_enabled      = false
  originshield_enabled   = false
  permacache_storagezone = 0
  websockets_enabled     = false
  log_forward_enabled    = false
  log_storage_enabled    = false

  # Logs (Bunny's dashboard statistics) without visitor IPs.
  log_enabled          = true
  log_anonymized       = true
  log_anonymized_style = "Drop"

  block_root_path     = true # no directory-style requests
  block_post_requests = true
  block_no_referer    = false # no domain yet: referrer rules come with it
  tls_support         = []    # TLS 1.2+ only

  # Every image needs a signed, expiring URL (api-public-read signs those of
  # published stories), so unpublished images aren't reachable. No IP binding:
  # visitors' addresses change (mobile networks).
  token_auth_enabled       = var.token_auth.images
  token_auth_ip_validation = false
}

# The pull zone Bunny made for the Stream library (embed and HLS delivery,
# thumbnails). Read for its hostname and token auth key only; the library
# resource manages its settings.
data "bunnynet_pullzone" "stream" {
  id = bunnynet_stream_library.media.pullzone
}

# TC11 (Joel, 14 December 2026): a caption file holds every word of a testimony, so it needs
# the same signed link as the video. Bunny puts its own edge rule `allow_captions` on every
# Stream pull zone, switching token auth off for `.vtt`; this rule switches it back on, and
# Bunny applies an "enable" over a "disable" whatever their order. Only this rule is
# managed: OpenTofu never owns the Stream pull zone or Bunny's own rules. Follows the
# Stream CDN switch, so turning CDN token auth off (rollback) removes it too.
resource "bunnynet_pullzone_edgerule" "stream_captions_token" {
  count = var.token_auth.stream_cdn ? 1 : 0

  pullzone    = bunnynet_stream_library.media.pullzone
  enabled     = true
  description = "require_token_captions"
  # Bunny numbers a new rule after its own three (0-2) and returns 3; left unset, the provider
  # plans 0 and the apply fails as an inconsistent result, tainting the rule.
  priority   = 3
  action     = "EnableTokenAuthentication"
  match_type = "MatchAny"
  triggers = [{
    type       = "UrlExtension"
    match_type = "MatchAny"
    patterns   = ["vtt"]
    parameter1 = null
    parameter2 = null
  }]
}

# TC12 (Joel, 14 December 2026: "TC12 try option A first, report back. set this script as one
# to run in tofu"): with the caption rule above, the player can't fetch a .vtt it names by an
# unsigned URL. Bunny's "captions in the HLS playlist" library setting lists them in the master
# playlist instead (EXT-X-MEDIA), so the player asks for them with the playlist's token. No
# provider release (0.19.2 to 0.21.1) has the setting, so OpenTofu runs a script that sets it
# (scripts/stream-library-setting.sh: reads it, writes only when it differs). It runs again when
# the library or the wanted value changes. A dashboard change is not seen as drift.
# On destroy it sets Bunny's default (false) back, reading the account key from Secret Manager
# (a destroy-time provisioner can only use self). Removing this block doesn't run that: set
# captions_in_playlist = false and apply first.
resource "terraform_data" "stream_library_setting" {
  triggers_replace = [bunnynet_stream_library.media.id, var.captions_in_playlist]
  input = {
    library_id = bunnynet_stream_library.media.id
    project    = var.project_id
    script     = "${path.module}/scripts/stream-library-setting.sh"
  }

  provisioner "local-exec" {
    command = self.input.script
    environment = {
      LIBRARY_ID    = self.input.library_id
      SETTING       = "EnableCaptionsInPlaylist"
      VALUE         = tostring(var.captions_in_playlist)
      BUNNY_API_KEY = var.account_api_key
    }
  }

  provisioner "local-exec" {
    when    = destroy
    command = self.input.script
    environment = {
      LIBRARY_ID       = self.input.library_id
      SETTING          = "EnableCaptionsInPlaylist"
      VALUE            = "false"
      BUNNY_KEY_SECRET = "bunny-account-api-key"
      GCP_PROJECT      = self.input.project
    }
  }
}
