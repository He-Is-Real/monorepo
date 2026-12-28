#!/usr/bin/env bash
# Installs the git pre-commit hook that scans staged changes for secrets with gitleaks
# (.gitleaks.toml: the default rules plus Bunny.net keys) and then lists the risk-register entries
# for staged files that hold a "risk: RISK-NNN" marker (never blocks). The hook runs its own copy of
# risk-hook.mjs, kept beside it, so it is the same on every branch.
# Also installs a pre-push hook: on a push to a pull request that is not a draft, the branch's CRAP
# warnings (crap-check.mjs, the checkout's own copy, as it runs the checkout's tests). It runs unit
# tests at most, and a warning or failure never stops the push; `git push --no-verify` skips it.
# Once per clone; worktrees share it. Run it again to update an installed hook.
#
#   mise install && tools/scripts/install-hooks.sh
set -euo pipefail

marker='# Written by tools/scripts/install-hooks.sh'
hooks="$(git rev-parse --path-format=absolute --git-path hooks)"
hook="$hooks/pre-commit"
push_hook="$hooks/pre-push"

for each in "$hook" "$push_hook"; do
  if [ -e "$each" ] && ! grep -qxF "$marker" "$each"; then
    echo "install-hooks.sh: $each exists and wasn't written by this script; merge it by hand" >&2
    exit 1
  fi
done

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
# Git's own variables (GIT_DIR and others) would reach the git commands inside the tests.
cat > "$push_hook" << HOOK
#!/usr/bin/env bash
$marker
cd "\$(git rev-parse --show-toplevel)" || exit 0
unset \$(git rev-parse --local-env-vars)
if command -v node > /dev/null && [ -d node_modules ] && [ -f tools/scripts/crap-check.mjs ]; then
  node tools/scripts/crap-check.mjs --pre-push >&2 || true
fi
exit 0
HOOK
chmod +x "$hook" "$push_hook"
echo "install-hooks.sh: installed $hook and $push_hook"
