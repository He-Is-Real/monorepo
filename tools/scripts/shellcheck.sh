#!/usr/bin/env bash
# Runs shellcheck over every shell script git tracks and fails on any finding. CI runs it; so can you
# (`mise install` gives the pinned shellcheck).
#
#   tools/scripts/shellcheck.sh
#
# A shell script is a tracked file ending `.sh`, or one whose first line is a sh or bash shebang, so a
# new script is checked without being listed here. A script with a shebang is checked as the shell it
# names, so a bash-only line in a `#!/bin/sh` script is a finding. One without (the `.sh` files under
# infra/worker-os/rootfs/etc/profile.d, which bash sources) is checked as bash.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

shebang='^#!.*([/[:blank:]]|env[[:blank:]]+)(ba)?sh([[:blank:]]|$)'
declared=()
sourced=()
while IFS= read -r -d '' file; do
  [ -f "$file" ] || continue # deleted in the working tree, or a submodule
  first=
  IFS= read -r first <"$file" || true # a last line with no newline still lands in $first
  if [[ $first =~ $shebang ]]; then
    declared+=("$file")
  elif [[ $file == *.sh ]]; then
    sourced+=("$file")
  fi
done < <(git ls-files -z)

count=$((${#declared[@]} + ${#sourced[@]}))
if [ "$count" -eq 0 ]; then
  echo "shellcheck.sh: found no shell scripts; the search is broken" >&2
  exit 1
fi

echo "shellcheck $(shellcheck --version | sed -n 's/^version: //p') over $count scripts"
status=0
if [ "${#declared[@]}" -ne 0 ]; then
  shellcheck --external-sources -- "${declared[@]}" || status=1
fi
if [ "${#sourced[@]}" -ne 0 ]; then
  shellcheck --shell=bash --external-sources -- "${sourced[@]}" || status=1
fi
exit "$status"
