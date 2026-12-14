# A throwaway machine for the CRAP report's run of infra/worker-os/checks/media-worker-prepare.sh
# with bash's trace on (tools/scripts/crap-report.mjs): the tools media-worker-prepare uses, the
# two accounts it needs, and a PC's transcription default. The script, the environment's settings
# and the check are mounted from the checkout at each run, so this image holds none of our code.
FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update \
 && apt-get install -y --no-install-recommends jq openssl \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --no-create-home --shell /usr/sbin/nologin worker-identity \
 && useradd --system --no-create-home --shell /usr/sbin/nologin media-worker \
 && mkdir -p /usr/libexec/worker-os /usr/lib/worker-os/media-worker \
 && echo false >/usr/lib/worker-os/media-worker/transcribe-default
