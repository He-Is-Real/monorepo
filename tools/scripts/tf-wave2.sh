#!/usr/bin/env bash
# When tofu-apply.yml plans wave 2 (cluster, images), from gcp's saved plan (CIT4 D,
# project/context/research/ci-timing.html; tests: tests/tf-wave2.test.mjs).
#
#   tofu show -json <gcp plan> | tools/scripts/tf-wave2.sh
#
# Prints `early` when the plan changes nothing but Cloud Run service and job images, in place,
# and no output: cluster and images read only gcp's outputs, so plans made before gcp's apply
# stay right and may be applied after it. Prints `late: <reason>` otherwise, and for a plan it
# can't read: then they plan after gcp's apply. OpenTofu doesn't check this for us, so keep the
# rule strict: any other attribute, any value known only after the apply, any other resource
# (data reads included) or any output action other than no-op means late.
#
# The plan JSON holds secret values: this prints only actions, addresses and output names.
# Exit codes: 64 usage, otherwise 0.
set -euo pipefail

if [ $# -ne 0 ]; then
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
fi

# shellcheck disable=SC2016 # jq program, not shell
rule='
  # The image paths of a Cloud Run service (template.containers[].image) and job
  # (template.template.containers[].image); blocks are lists in the plan JSON.
  def without_images($type):
    if $type == "google_cloud_run_v2_service" then del(.template[]?.containers[]?.image)
    else del(.template[]?.template[]?.containers[]?.image) end;
  def image_only:
    .mode == "managed"
    and (.type == "google_cloud_run_v2_service" or .type == "google_cloud_run_v2_job")
    and .change.actions == ["update"]
    and (.type as $t | (.change.before | without_images($t)) == (.change.after | without_images($t)))
    and (.type as $t | [(.change.after_unknown // {}) | without_images($t) | paths(. == true)] == []);

  # The shape the pinned OpenTofu (mise.toml) writes: format_version 1.x, errored false, and
  # resource_changes always, listing unchanged resources as no-op (gcp has resources).
  # output_changes is left out when the root module has no outputs, so absent means none.
  # Anything else (another major, null, a wrong type) is a plan this can not read.
  def readable:
    type == "object"
    and (.format_version | type == "string" and test("^1\\.[0-9]+$"))
    and .errored == false
    and (.resource_changes | type == "array")
    and all(.resource_changes[]; type == "object" and (.address | type == "string")
      and (.change.actions | type == "array"))
    and ((has("output_changes") | not) or (.output_changes | type == "object"))
    and all(.output_changes // {} | .[]; .actions | type == "array");

  # One JSON document (slurped), or the plan is unreadable.
  if length == 1 then .[0] else null end
  | if readable | not then
    "late: could not read the plan"
  else
    [.resource_changes[] | select(.change.actions != ["no-op"])
      | select(image_only | not) | "\(.change.actions | join(",")) \(.address)"] as $other
    | [.output_changes // {} | to_entries[] | select(.value.actions != ["no-op"]) | .key] as $outputs
    | if $other != [] then "late: changes beyond Cloud Run images: \($other | join(", "))"
      elif $outputs != [] then "late: outputs change: \($outputs | join(", "))"
      else "early" end
  end
'
jq -rs "$rule" 2> /dev/null || echo 'late: could not read the plan'
