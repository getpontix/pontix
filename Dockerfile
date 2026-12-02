# One image runs the control panel and the HTTP MCP server, so a newcomer needs
# `docker compose up` and nothing else. Debian rather than Alpine: some of the
# tooling a connector may reach for (a headed Chromium over CDP, native modules)
# ships glibc builds only.
FROM node:22-bookworm-slim AS build
WORKDIR /app
# The pnpm version comes from `packageManager` in package.json, so the image
# installs with the same one the lockfile was written by.
RUN corepack enable
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY adapters ./adapters
RUN pnpm install --frozen-lockfile && pnpm -r build
# Drops devDependencies in place. Copying only `dist` into a fresh stage would
# lose the workspace symlinks the CLI uses to find `adapters/<id>`.
RUN pnpm install --frozen-lockfile --prod

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app /app
COPY docker/entrypoint.mjs /usr/local/bin/pontix-entrypoint.mjs

# The panel shells out to the CLI rather than importing adapter code, so the
# CLI has to be executable in the image.
ENV PONTIX_PANEL_HOST=0.0.0.0 \
    PONTIX_PANEL_PORT=7801 \
    PONTIX_CLI=/app/packages/cli/dist/index.js \
    PONTIX_DATA_DIR=/data

# A fresh named volume mounts root-owned unless the image already owns the
# path, and nothing here runs as root. The entrypoint creates the subdirectories
# with their own modes.
RUN chmod +x packages/cli/dist/index.js packages/panel/dist/index.js \
    && mkdir -p /data && chown node:node /data

# 7801 is the panel, 7800 the MCP server. A container is only reachable if it
# binds every interface; put TLS in front before publishing either beyond the
# host.
EXPOSE 7800 7801
VOLUME /data
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7800/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["node", "/usr/local/bin/pontix-entrypoint.mjs"]
