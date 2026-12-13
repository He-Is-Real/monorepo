#!/usr/bin/bash
# Build-time check of /usr/libexec/worker-os/media-worker-prepare (infra/worker-os/Containerfile
# runs it as root, with /var, /run and /tmp on throwaway tmpfs mounts and /etc's account files put
# back afterwards). The script runs as root but copies files from a folder the certificate agent's
# account owns, so it must never copy a file that account points it at with a symlink, nor one
# another account owns. Each case sets up a fake enrolled machine, runs the script and checks
# what reached /run/media-worker.
set -euo pipefail
prepare=/usr/libexec/worker-os/media-worker-prepare
src=/var/lib/worker-identity
copy=/run/media-worker/identity
fail() {
  echo "media-worker-prepare check: $*" >&2
  exit 1
}

enrolled() {
  rm -rf "$src" /run/media-worker
  install -d -m 0700 -o worker-identity -g worker-identity "$src" "$src/keys"
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 -subj /CN=cw-test \
    -keyout /tmp/key.pem -out /tmp/cert.pem 2>/dev/null
  cat /tmp/cert.pem /tmp/key.pem >"$src/keys/current.pem"
  echo '{"type":"external_account","credential_source":{"certificate":{"certificate_config_location":"/x"}}}' \
    >"$src/credentials.json"
  echo '{"project":"heisreal-dev","projectNumber":"123456789012","serviceAccount":"media-worker@heisreal-dev.iam.gserviceaccount.com"}' \
    >"$src/identity.json"
  echo dev >"$src/environment"
  for f in credentials.json identity.json environment keys/current.pem; do
    chown worker-identity:worker-identity "$src/$f"
    chmod 0600 "$src/$f"
  done
}

# 1. An ordinary enrolled machine: the copy and the settings are written, the copy's folders are
#    root's and its files the worker's.
enrolled
"$prepare" 2>/dev/null || fail "refused an ordinary enrolled machine"
grep -qx 'GCP_PROJECT=heisreal-dev' /run/media-worker/worker.env || fail "no settings written"
cmp -s "$src/keys/current.pem" "$copy/keys/current.pem" || fail "the certificate was not copied"
[ "$(stat -c '%U %a' "$copy")" = "root 750" ] || fail "the copy's folder is not root's"
[ "$(stat -c '%U %a' "$copy/identity.json")" = "media-worker 600" ] || fail "the copy is not the worker's"

# 2. Each file, and each folder, in turn replaced by a symlink to a root-only file, or owned by
#    root: refused, and nothing of root's file reaches the copy.
secret=/etc/shadow
for path in identity.json credentials.json keys/current.pem environment; do
  for how in symlink root-owned; do
    enrolled
    rm -f "$copy/identity.json"
    case "$how" in
      symlink) rm "$src/$path" && ln -s "$secret" "$src/$path" && chown -h worker-identity: "$src/$path" ;;
      root-owned) chown root:root "$src/$path" ;;
    esac
    if "$prepare" 2>/dev/null; then fail "copied $path when it was $how"; fi
    if grep -rqF -- "$(head -n 1 "$secret")" /run/media-worker 2>/dev/null; then
      fail "root's file reached the copy through $path ($how)"
    fi
  done
done
for dir in "$src" "$src/keys"; do
  enrolled
  mv "$dir" "$dir.real"
  ln -s "$dir.real" "$dir"
  chown -h worker-identity: "$dir"
  if "$prepare" 2>/dev/null; then fail "followed a symlink in place of $dir"; fi
  rm "$dir" && mv "$dir.real" "$dir"
done
enrolled
chown root:root "$src/keys"
if "$prepare" 2>/dev/null; then fail "copied from a keys folder root owns"; fi

# 3. The renewal copy (`identity`) checks the same.
enrolled
"$prepare" 2>/dev/null
rm "$src/keys/current.pem" && ln -s "$secret" "$src/keys/current.pem"
if "$prepare" identity 2>/dev/null; then fail "the renewal copy followed a symlink"; fi
cmp -s /tmp/cert.pem <(openssl x509 -in "$copy/keys/current.pem") ||
  fail "a refused renewal changed the copy"
rm -rf "$src" /run/media-worker /tmp/key.pem /tmp/cert.pem
echo "media-worker-prepare check: passed"
