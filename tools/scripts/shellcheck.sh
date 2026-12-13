#!/usr/bin/env bash
# Runs shellcheck over every shell script git tracks and fails on any finding. CI runs it; so can you
# (`mise install` gives the pinned shellcheck).
#
#   tools/scripts/shellcheck.sh
#
# A shell script is a tracked file ending `.sh`, or one whose first line is a sh or bash shebang, so a
# new script is checked without being listed here. Scripts are read as bash: the `.sh` files under
# infra/worker-os/rootfs/etc/profile.d have no shebang and are sourced by bash.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

shebang='^#!.*([/ ]|env +)(ba)?sh( |$)'
scripts=()
while IFS= read -r -d '' file; do
  [ -f "$file" ] || continue # deleted in the working tree, or a submodule
  first=
  IFS= read -r first <"$file" || true # a last line with no newline still lands in $first
  if [[ $file == *.sh || $first =~ $shebang ]]; then
    scripts+=("$file")
  fi
done < <(git ls-files -z)

if [ "${#scripts[@]}" -eq 0 ]; then
  echo "shellcheck.sh: found no shell scripts; the search is broken" >&2
  exit 1
fi

echo "shellcheck $(shellcheck --version | sed -n 's/^version: //p') over ${#scripts[@]} scripts"
shellcheck --shell=bash --external-sources -- "${scripts[@]}"
