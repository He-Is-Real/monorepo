# Container image for a NestJS service. Copied into apps/<name>/dist by the
# `copy-dockerfile` Nx target; the build context is the service's
# pruned build output (apps/<name>/dist after `nx run <name>:prune`): the
# webpack bundle plus a trimmed package.json/pnpm-lock.yaml.
#
#   pnpm nx run api-public-read:container   (builds, prunes and runs docker build)

# --- production dependencies --------------------------------------------------
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY workspace_modules ./workspace_modules
RUN corepack enable \
 && corepack prepare pnpm@12.30.1 --activate \
 && pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted

# --- runtime: distroless (no shell, no package manager, non-root) ------------
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY *.js ./
# The git commit this image was built from, written on every log line as service.version
# (LG-10): Release Images passes the commit's first 12 hex digits (snapshot-<sha> for a snapshot
# image). After the COPYs, so it never invalidates their layer cache.
ARG SERVICE_VERSION=dev
ENV SERVICE_VERSION=$SERVICE_VERSION
USER nonroot
CMD ["main.js"]
