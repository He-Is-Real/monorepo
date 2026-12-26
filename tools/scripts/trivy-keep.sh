#!/usr/bin/env bash
# Keeps the image findings someone can act on, for the security scan
# (.github/workflows/security-scan.yml; tests: tests/trivy-keep.test.mjs).
#
#   tools/scripts/trivy-keep.sh <trivy-report.json> <cisa-kev.json> > kept.json
#
# Keeps a vulnerability when its package has a fixed version, or when CISA's Known Exploited
# Vulnerabilities catalogue lists it (being attacked, fix or not). Drops the rest: no fix and not
# known to be attacked. Everything else in the Trivy JSON report is passed through, so
# `trivy convert` still reads it. Exits 1 when either file can't be read, or when the catalogue
# is not a list of entries that each have a CVE id (a broken download must not hide an attacked
# flaw); 64 on wrong use.
set -euo pipefail

if [ $# -ne 2 ]; then
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 64
fi
report="$1" kev="$2"
# shellcheck disable=SC2016 # a jq program
usable='.vulnerabilities | type == "array" and length > 0
  and all(.[]; .cveID | type == "string" and test("^CVE-[0-9]{4}-[0-9]+$"))'
if ! jq -e "$usable" "$kev" > /dev/null 2>&1; then
  echo "::error::no usable Known Exploited Vulnerabilities catalogue ($kev)" >&2
  exit 1
fi
# shellcheck disable=SC2016 # a jq program: $kev and $listed are jq's, not the shell's
keep='(reduce $kev[0].vulnerabilities[].cveID as $id ({}; .[$id] = true)) as $listed
  | .Results |= map(if .Vulnerabilities then .Vulnerabilities |= map(select(
      ((.FixedVersion // "") != "") or $listed[.VulnerabilityID]
    )) else . end)'
jq --slurpfile kev "$kev" "$keep" "$report"
