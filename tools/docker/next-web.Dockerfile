# Container image for the Next.js site (apps/web). The build context is
# apps/web/dist, assembled by `nx run web:prune` from Next's standalone output
# (.next/standalone: server.js plus only the node_modules it traced) with the
# static assets beside it. Nothing is installed here: same distroless runtime
# as the NestJS services (nest-service.Dockerfile).
#
#   pnpm nx run web:container   (builds, assembles apps/web/dist and runs docker build)

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=8080
# Root-owned and read-only to the server: no ISR or image cache is written yet.
COPY node_modules ./node_modules
COPY apps ./apps
# The git commit this image was built from, written on every log line as service.version
# (LG-10): Release Images passes the commit's first 12 hex digits (snapshot-<sha> for a snapshot
# image). After the COPYs, so it never invalidates their layer cache.
ARG SERVICE_VERSION=dev
ENV SERVICE_VERSION=$SERVICE_VERSION
WORKDIR /app/apps/web
USER nonroot
CMD ["server.js"]
