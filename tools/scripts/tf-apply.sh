#!/usr/bin/env bash
# tofu-apply.yml's apply step for one dev root (tests: tests/tf-apply.test.mjs).
#
#   tools/scripts/tf-apply.sh <root> <saved plan> [private log]
#
# Applies the saved plan. If OpenTofu refuses it as stale (another apply changed the state after
# it was planned, such as a local `tf.sh <root> apply` while the run waited on CI), plans once
# more at the checked-out commit and applies that plan. When the other apply already made the
# changes, that plan is empty and nothing more is applied. Any other failure, or a second stale
# plan, fails.
#
# Dev only: the second plan is applied without anyone reading it, which dev allows (dev applies
# need no approval, Joel 2026-11-27). A production apply must apply exactly the plan a person
# approved, so this refuses roots outside infra/terraform/live/dev.
#
# With a private log (bunny), all tofu output goes there and the job log gets only fixed lines
# and `tf.sh <root> plan-summary`; without one, tofu output goes to the job log as well.
# The step summary gets a line for a stale plan, and the second plan's summary. A stale plan
# also sets the step output replanned=true.
#
# TF_SH overrides tf.sh (tests). Exit codes: 64 usage, 1 failure or refusal.
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
tf_sh="${TF_SH:-$repo/tools/scripts/tf.sh}"

usage() {
  sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
}
[ $# -eq 2 ] || [ $# -eq 3 ] || usage
root="$1" plan="$2" log="${3:-}"
case "$root" in
gcp | cluster | bunny | stripe | axiom | openrouter | cloudflare) ;;
*)
  echo "tf-apply.sh: '$root' is not a dev root this applies (gcp, cluster, bunny, stripe, axiom, openrouter, cloudflare)" >&2
  exit 64
  ;;
esac
[ -d "$repo/infra/terraform/live/dev/$root" ] || {
  echo "tf-apply.sh: no infra/terraform/live/dev/$root" >&2
  exit 64
}
[ "${GITHUB_ACTIONS:-}" = true ] || {
  echo "tf-apply.sh: runs only in GitHub Actions; locally, use tf.sh $root apply" >&2
  exit 1
}
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

# tf.sh with its output in $scratch/out, and also in the private log or the job log.
tofu_step() {
  local status=0
  "$tf_sh" "$root" "$@" > "$scratch/out" 2>&1 || status=$?
  if [ -n "$log" ]; then
    cat "$scratch/out" >> "$log"
  else
    cat "$scratch/out"
  fi
  return "$status"
}

status=0
tofu_step apply -input=false -no-color "$plan" || status=$?
[ "$status" -ne 0 ] || exit 0
if ! grep -q 'Saved plan is stale' "$scratch/out"; then
  echo "tf-apply.sh: $root apply failed (exit $status)"
  exit 1
fi

# Plans other roots made from this root's outputs before now may be stale too: tofu-apply.yml
# plans wave 2 again when gcp says so.
[ -z "${GITHUB_OUTPUT:-}" ] || echo replanned=true >> "$GITHUB_OUTPUT"

note="Saved plan is stale: the $root state changed after this run planned (another apply ran). Planning again at this commit."
echo "$note"
echo "**$note**" >> "$summary"

# State the other apply wrote may hold Bunny keys this job hasn't masked yet.
if [ "$root" = bunny ]; then
  "$tf_sh" bunny-mask state || exit 1
fi

status=0
tofu_step plan -input=false -detailed-exitcode -out="$scratch/tfplan" -no-color || status=$?
case "$status" in
0)
  echo "$root: nothing left to change; the other apply already made these changes."
  echo 'Planned again: no changes left.' >> "$summary"
  exit 0
  ;;
2) ;;
*)
  echo "tf-apply.sh: $root plan failed (exit $status)"
  exit 1
  ;;
esac

changes="$("$tf_sh" "$root" plan-summary "$scratch/tfplan")" || exit 1
echo "$changes"
# shellcheck disable=SC2016 # literal Markdown fences
printf 'Planned again:\n```\n%s\n```\n' "$changes" >> "$summary"

status=0
tofu_step apply -input=false -no-color "$scratch/tfplan" || status=$?
if [ "$status" -ne 0 ]; then
  echo "tf-apply.sh: $root apply of the second plan failed (exit $status)"
  exit 1
fi
