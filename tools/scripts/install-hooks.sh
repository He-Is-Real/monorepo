#!/usr/bin/env bash
# Installs the git pre-commit hook that scans staged changes for secrets with gitleaks
# (.gitleaks.toml: the default rules plus Bunny.net keys) and then lists the risk-register entries
# for staged files that hold a "risk: RISK-NNN" marker (never blocks). The hook runs its own copy of
# risk-hook.mjs, kept beside it, so it is the same on every branch.
# Once per clone; worktrees share it. Run it again to update an installed hook.
#
#   mise install && tools/scripts/install-hooks.sh
set -euo pipefail

marker='# Written by tools/scripts/install-hooks.sh'
hooks="$(git rev-parse --path-format=absolute --git-path hooks)"
hook="$hooks/pre-commit"

if [ -e "$hook" ] && ! grep -qxF "$marker" "$hook"; then
  echo "install-hooks.sh: $hook exists and wasn't written by this script; merge it by hand" >&2
  exit 1
fi

scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$hooks/risk-hook/docs-check"
cp "$scripts/risk-hook.mjs" "$hooks/risk-hook/"
cp "$scripts"/docs-check/{risk-markers,risks,text}.mjs "$hooks/risk-hook/docs-check/"
cat > "$hook" << HOOK
#!/usr/bin/env bash
$marker
top="\$(git rev-parse --show-toplevel)"
command -v gitleaks > /dev/null || {
  echo "gitleaks not found: run mise install" >&2
  exit 1
}
gitleaks git --pre-commit --staged --redact --no-banner --config "\$top/.gitleaks.toml" || exit
risk_hook="\$(dirname "\$0")/risk-hook/risk-hook.mjs"
if command -v node > /dev/null && [ -f "\$risk_hook" ]; then
  node "\$risk_hook" staged || true
fi
HOOK
chmod +x "$hook"
echo "install-hooks.sh: installed $hook"
