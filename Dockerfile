# One image runs the control panel and the HTTP MCP server, so a newcomer needs
# `docker compose up` and nothing else. Debian rather than Alpine: some of the
# tooling a connector may reach for (a headed Chromium over CDP, native modules)
# ships glibc builds only.
FROM node:24-bookworm-slim AS build
WORKDIR /app
# The pnpm version comes from `packageManager` in package.json, so the image
# installs with the same one the lockfile was written by.
RUN corepack enable
# The release manifest is baked in so the panel knows which version of every
# package this image was built from, and can tell when a newer release exists.
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json .release-please-manifest.json ./
COPY packages ./packages
# No connector is built into the image: each one is installed from npm into the
# module layer under /data/modules (by the panel's Install button, or at start
# for the ones panel.json enables), so a new connector or version never needs a
# new image. The workspace's `adapters/*` is therefore filtered out of the
# install and the build, and its sources are never copied.
RUN pnpm install --frozen-lockfile --filter '!./adapters/**' && pnpm --filter '!./adapters/**' -r build
# `pontix login` loads playwright-core through a dynamic import and deliberately
# declares it nowhere, so that npm installs of the CLI never carry a browser
# library. In this image the browser is the sidecar, driven over CDP, which needs
# only the library (no browser download, no dependencies of its own). The version
# in the lockfile is kept as a plain copy across the production prune below, so
# the image uses exactly the one the tests ran against and needs no second pin.
RUN cp -rL node_modules/playwright-core /opt/playwright-core
# Drops devDependencies in place. Copying only `dist` into a fresh stage would
# lose the workspace symlinks between the packages (the CLI to core and
# mcp-runtime, the panel to core), so the whole tree is kept.
RUN pnpm install --frozen-lockfile --prod --filter '!./adapters/**' \
    && cp -r /opt/playwright-core node_modules/playwright-core \
    # Workspace links to the excluded adapters (the CLI's test-only one to
    # mercadona) survive the prune and would dangle: remove every dangling
    # symlink, then fail the build if any is left.
    && find . -xtype l -delete \
    && test -z "$(find . -xtype l)"

FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app /app
COPY docker/entrypoint.mjs /usr/local/bin/pontix-entrypoint.mjs

# The panel shells out to the CLI rather than importing adapter code, so the
# CLI has to be executable in the image. PONTIX_PANEL_CONFIG is what the
# entrypoint sets too: here it also reaches `docker compose exec`, so
# `pontix-panel reset-password` finds the account.
ENV PONTIX_PANEL_HOST=0.0.0.0 \
    PONTIX_PANEL_PORT=7801 \
    PONTIX_CLI=/app/packages/cli/dist/index.js \
    PONTIX_DATA_DIR=/data \
    PONTIX_PANEL_CONFIG=/data/state/panel.json

# A fresh named volume mounts root-owned unless the image already owns the
# path, and nothing here runs as root. The entrypoint creates the subdirectories
# with their own modes. /browser-auth is where the entrypoint writes the sign-in
# browser's password; the same rule applies to that volume. /icons is where the
# panel downloads each connector's official icon, so a named volume there has to
# be writable too (a bind mount keeps the host's ownership either way).
RUN chmod +x packages/cli/dist/index.js packages/panel/dist/index.js \
    && ln -s /app/packages/panel/dist/index.js /usr/local/bin/pontix-panel \
    && mkdir -p /data /browser-auth /icons && chown node:node /data /browser-auth /icons

# 7801 is the panel, 7800 the MCP server. A container is only reachable if it
# binds every interface; put TLS in front before publishing either beyond the
# host.
EXPOSE 7800 7801
VOLUME /data
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:7800/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["node", "/usr/local/bin/pontix-entrypoint.mjs"]
