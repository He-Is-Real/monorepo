# A throwaway worker machine for running the worker machines' bash scripts unchanged, at the paths
# they are installed at: the CRAP report's run of infra/worker-os/checks/media-worker-prepare.sh
# (tools/scripts/crap-report.mjs) and the scripts' node tests (tools/scripts/tests/worker-machine.mjs).
# It holds the tools the scripts use (jq, openssl, ssh-keygen, and nc for a stand-in worker that
# listens), the accounts and group they need, and a PC's transcription default. The scripts, their
# settings and the tests' stand-in programs are mounted from the checkout at each run, so this
# image holds none of our code; it runs without a network.
FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update \
 && apt-get install -y --no-install-recommends jq openssl openssh-client netcat-openbsd \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --no-create-home --shell /usr/sbin/nologin worker-identity \
 && useradd --system --no-create-home --shell /usr/sbin/nologin media-worker \
 && groupadd --system cloudflared \
 && mkdir -p /usr/libexec/worker-os /usr/lib/worker-os/media-worker \
 && echo false >/usr/lib/worker-os/media-worker/transcribe-default
