# #106: a change to the Stream library must not write a new version of the Stream token key's
# secret. The pull zone's id is passed in as a known value (stream_pullzone_id), so the zone is
# read at plan time and the version number, derived from the key, is known in the plan. Before,
# the id came from the library, which is unknown whenever the library changes; the key and the
# version were then unknown too, and OpenTofu replaced the version. Mock providers.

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
  project_id         = "heisreal-dev"
  environment        = "dev"
  stream_pullzone_id = 103
}

# In a plan the library's computed attributes (pullzone among them) are unknown, as they are in
# an update. The token key's version is still known, and is the one derived from the key.
run "stream_key_version_known_at_plan" {
  command = plan

  assert {
    condition     = google_secret_manager_secret_version.app["bunny-stream-token-key"].secret_data_wo_version == tostring(parseint(substr(sha256("mock-stream-token-key"), 0, 12), 16))
    error_message = "The Stream token key's version is known at plan time, so a library change leaves it alone (#106)."
  }
}

run "another_pull_zone_refused" {
  command = plan
  variables {
    stream_pullzone_id = 999
  }
  expect_failures = [bunnynet_stream_library.media]
}
