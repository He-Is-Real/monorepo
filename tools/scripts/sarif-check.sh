#!/usr/bin/env bash
# Fails unless a scanner wrote a usable SARIF file, so a broken scan can't upload as a clean one
# (.github/workflows/security-scan.yml; tests: tests/sarif-check.test.mjs).
#
#   tools/scripts/sarif-check.sh <file.sarif> <tool name>
#
# Usable: JSON, at least one run, every run from <tool name>, each with a results list (empty is
# fine: no findings), and no run that says it failed (executionSuccessful false, or a notification
# at level error). Prints one line with no findings in it, for the step summary. Exits 1 when not
# usable, 64 on wrong use.
set -euo pipefail

if [ $# -ne 2 ]; then
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
fi
file="$1" tool="$2"
# shellcheck disable=SC2016 # a jq program: $tool is jq's, not the shell's
usable='(.runs | type == "array" and length > 0)
  and all(.runs[]; .tool.driver.name == $tool and (.results | type == "array")
    and all(.invocations[]?; .executionSuccessful != false
      and all(.toolExecutionNotifications[]?, .toolConfigurationNotifications[]?; .level != "error")))'
if ! jq -e --arg tool "$tool" "$usable" "$file" > /dev/null 2>&1; then
  echo "::error::$tool wrote no usable SARIF result ($file)" >&2
  exit 1
fi
echo "- $tool: result file checked"
