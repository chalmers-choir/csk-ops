# syntax=docker/dockerfile:1
#
# The CSK Ops release image: the API, which also serves the web app, on port 3000. Build it from the repository root:
#   docker build -f deploy/Dockerfile .

FROM oven/bun:1.4.5-slim AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY shared/package.json shared/
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.5-slim
WORKDIR /app
# The release's version (the shared release workflow passes it), reported on /api/health.
ARG APP_VERSION=dev
ENV NODE_ENV=production
COPY --from=build /app/apps/api/dist/server.mjs ./
COPY --from=build /app/apps/web/dist ./web
# Report this image's version even if Compose sets APP_VERSION.
RUN printf '%s\n' "$APP_VERSION" > /app/build-version.txt
USER bun
ENTRYPOINT ["sh", "-ec", "APP_VERSION=$(cat /app/build-version.txt); export APP_VERSION; exec \"$@\"", "release"]
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "const r = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/api/health`); process.exit(r.ok ? 0 : 1)"]
CMD ["bun", "server.mjs"]
