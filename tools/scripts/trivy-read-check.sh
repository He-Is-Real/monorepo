#!/usr/bin/env bash
# Fails when Trivy's configuration scan left out a file it should have read, so a partly read scan
# can't upload as a clean one (.github/workflows/security-scan.yml; tests:
# tests/trivy-read-check.test.mjs). Trivy skips a file it can't parse and still exits 0: an
# OpenTofu file with an ERROR line in its log, a Kubernetes file without a word.
#
#   tools/scripts/trivy-read-check.sh <trivy-report.json> <trivy-log> [file...]
#
# Fails when the log has an ERROR line about one of our files (printing only the file's name),
# when a listed file is not a target in the report, or when the report holds no OpenTofu at all.
# An ERROR from one of Trivy's own checks ([rego]: the file was read, that check crashed, the
# others ran) is a warning naming the check. Prints one line with no findings in it, for the step
# summary. Exits 1 when not fully read, 64 on wrong use.
set -euo pipefail

if [ $# -lt 2 ]; then
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
fi
report="$1" log="$2"
shift 2
if [ ! -r "$log" ]; then
  echo "::error::no Trivy log ($log)" >&2
  exit 1
fi
targets=$(jq -r '.Results[]?.Target' "$report" 2> /dev/null) && [ -n "$targets" ] || {
  echo "::error::no usable Trivy report ($report)" >&2
  exit 1
}
failed=0
# The file's name only: the rest of the line quotes the file's content.
while IFS= read -r line; do
  file=$(sed -n 's/.*file_path="\([^"]*\)".*/\1/p' <<< "$line")
  if [[ $line == *$'\t[rego] '* ]]; then
    echo "::warning::Trivy check ${file##*/} could not run on a resource; the other checks ran" >&2
    continue
  fi
  echo "::error::Trivy could not read ${file:-a file}" >&2
  failed=1
done < <(grep -P '\tERROR\t' "$log" || true)
for file in "$@"; do
  if ! grep -qxF -- "$file" <<< "$targets"; then
    echo "::error::Trivy did not read $file" >&2
    failed=1
  fi
done
if ! jq -e '[.Results[] | select(.Type == "terraform")] | length > 0' "$report" > /dev/null; then
  echo "::error::Trivy read no OpenTofu files" >&2
  failed=1
fi
[ "$failed" = 0 ] || exit 1
echo "- Trivy: every file read"
