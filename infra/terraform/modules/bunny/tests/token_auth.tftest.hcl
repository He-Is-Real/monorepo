# D52: token auth is on, the two token auth keys reach Secret Manager, and only the
# named readers may read them (no other bunny-* secret). Mock providers: no
# Bunny or Google access.

mock_provider "bunnynet" {
  mock_resource "bunnynet_storage_zone" {
    defaults = { id = 101 }
  }
  mock_resource "bunnynet_stream_library" {
    defaults = { id = 102, pullzone = 103 }
  }
  mock_data "bunnynet_pullzone" {
    defaults = {
      name           = "vz-test"
      cdn_domain     = "b-cdn.net"
      token_auth_key = "mock-stream-token-key"
    }
  }
}
mock_provider "google" {}

variables {
  account_api_key     = "mock-account-key"
  project_id          = "heisreal-dev"
  environment         = "dev"
  signing_key_readers = ["serviceAccount:api-public-read@heisreal-dev.iam.gserviceaccount.com"]
}

run "token_auth_on_by_default" {
  command = plan

  assert {
    condition     = bunnynet_stream_library.media.view_token_authentication_required && bunnynet_stream_library.media.cdn_token_authentication_required
    error_message = "The Stream player and Stream CDN refuse unsigned links (D52)."
  }
  assert {
    condition     = bunnynet_pullzone.images.token_auth_enabled && !bunnynet_pullzone.images.token_auth_ip_validation
    error_message = "The images pull zone refuses unsigned links, without IP binding (D52)."
  }
}

# apply (mocked): the data source is read after the library, so its values are
# known only then. Targeted at what it checks: the site-assets collection has
# prevent_destroy, so applying it here would fail the test's clean-up destroy.
run "signing_keys_in_secret_manager" {
  command = apply
  plan_options {
    target = [google_secret_manager_secret.app, data.bunnynet_pullzone.stream]
  }

  assert {
    condition = alltrue([for id in ["bunny-stream-token-key", "bunny-images-token-key"] :
    contains(keys(google_secret_manager_secret.app), id)])
    error_message = "Both token auth keys are copied into Secret Manager."
  }
  assert {
    condition     = output.stream_cdn_hostname == "vz-test.b-cdn.net"
    error_message = "The Stream CDN hostname comes from the library's pull zone."
  }
}

run "readers_get_only_the_signing_keys" {
  command = plan

  assert {
    condition = (
      length(google_secret_manager_secret_iam_member.signing_key_readers) == 2 &&
      toset([for g in google_secret_manager_secret_iam_member.signing_key_readers : g.secret_id]) == toset(["bunny-stream-token-key", "bunny-images-token-key"]) &&
      alltrue([for g in google_secret_manager_secret_iam_member.signing_key_readers :
        g.member == "serviceAccount:api-public-read@heisreal-dev.iam.gserviceaccount.com" &&
      g.role == "roles/secretmanager.secretAccessor"])
    )
    error_message = "api-public-read may read the two token auth keys and nothing else."
  }
}

run "no_readers_no_grants" {
  command = plan
  variables {
    signing_key_readers = []
  }

  assert {
    condition     = length(google_secret_manager_secret_iam_member.signing_key_readers) == 0
    error_message = "Without readers there are no grants."
  }
}

run "public_readers_refused" {
  command = plan
  variables {
    signing_key_readers = ["allUsers"]
  }
  expect_failures = [var.signing_key_readers]
}

run "people_and_groups_refused" {
  command = plan
  variables {
    signing_key_readers = ["group:developers@heisreal.today"]
  }
  expect_failures = [var.signing_key_readers]
}

run "other_projects_accounts_refused" {
  command = plan
  variables {
    signing_key_readers = ["serviceAccount:api-public-read@heisreal-prod.iam.gserviceaccount.com"]
  }
  expect_failures = [var.signing_key_readers]
}

run "token_auth_can_be_turned_off_per_delivery" {
  command = plan
  variables {
    token_auth = { stream_embed = true, stream_cdn = false, images = true }
  }

  assert {
    condition     = !bunnynet_stream_library.media.cdn_token_authentication_required && bunnynet_stream_library.media.view_token_authentication_required
    error_message = "The rollback switch turns off only Stream's CDN token auth."
  }
}

run "player_controls_are_touch_sized_without_script" {
  command = plan

  assert {
    condition = (
      strcontains(bunnynet_stream_library.media.player_custom_head, "min-width: 44px") &&
      strcontains(bunnynet_stream_library.media.player_custom_head, "min-height: 44px") &&
      !strcontains(lower(bunnynet_stream_library.media.player_custom_head), "<script") &&
      !strcontains(lower(bunnynet_stream_library.media.player_custom_head), "javascript:") &&
      !strcontains(lower(bunnynet_stream_library.media.player_custom_head), "@import") &&
      !strcontains(lower(bunnynet_stream_library.media.player_custom_head), "url(") &&
      strcontains(bunnynet_stream_library.media.player_custom_head, "background: #000")
    )
    error_message = "The player's custom head sizes controls to 44 px, makes the player opaque and is plain CSS: no script, imports or external URLs."
  }
}

# Site videos live in their own collection of the same library, so they share its player,
# encoding and token auth.
run "site_assets_collection_in_the_media_library" {
  command = plan

  assert {
    condition     = bunnynet_stream_collection.site_assets.name == "site-assets" && bunnynet_stream_collection.site_assets.library == 102
    error_message = "The site-assets collection is in the media library."
  }
}

# TC11: Bunny's own allow_captions rule switches token auth off for caption files; ours switches
# it back on, on the library's own pull zone, and goes with the Stream CDN switch.
run "caption_files_need_a_token" {
  command = plan

  assert {
    condition = (
      length(bunnynet_pullzone_edgerule.stream_captions_token) == 1 &&
      bunnynet_pullzone_edgerule.stream_captions_token[0].pullzone == 103 &&
      bunnynet_pullzone_edgerule.stream_captions_token[0].enabled &&
      bunnynet_pullzone_edgerule.stream_captions_token[0].action == "EnableTokenAuthentication" &&
      bunnynet_pullzone_edgerule.stream_captions_token[0].triggers[0].type == "UrlExtension" &&
      bunnynet_pullzone_edgerule.stream_captions_token[0].triggers[0].patterns == tolist(["vtt"])
    )
    error_message = "The Stream pull zone checks the token for .vtt caption files (TC11)."
  }
}

run "caption_rule_follows_the_stream_cdn_switch" {
  command = plan
  variables {
    token_auth = { stream_embed = true, stream_cdn = false, images = true }
  }

  assert {
    condition     = length(bunnynet_pullzone_edgerule.stream_captions_token) == 0
    error_message = "With Stream CDN token auth off, the caption rule goes too."
  }
}

# TC12: OpenTofu runs the checked-in script that sets the library's "captions in the HLS
# playlist", for this library, again whenever the library or the wanted value changes. The key
# reaches it only through the provisioner's environment (an ephemeral variable), never in input.
run "captions_listed_in_the_playlist" {
  command = plan

  assert {
    condition = (
      terraform_data.stream_library_setting.input.library_id == 102 &&
      terraform_data.stream_library_setting.triggers_replace[0] == 102 && terraform_data.stream_library_setting.triggers_replace[1] == true &&
      fileexists(terraform_data.stream_library_setting.input.script)
    )
    error_message = "The library-setting script runs for the media library with captions in the playlist on (TC12)."
  }
  assert {
    condition     = !anytrue([for v in values(terraform_data.stream_library_setting.input) : strcontains(tostring(v), "mock-account-key")])
    error_message = "The account key is never stored in the resource's input (state)."
  }
}

run "captions_in_playlist_can_be_turned_off" {
  command = plan
  variables {
    captions_in_playlist = false
  }

  assert {
    condition     = terraform_data.stream_library_setting.triggers_replace[0] == 102 && terraform_data.stream_library_setting.triggers_replace[1] == false
    error_message = "Turning the setting off changes the trigger, so the script runs again with false."
  }
}
