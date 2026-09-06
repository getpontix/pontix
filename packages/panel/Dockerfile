# The panel is a web server, so a container fits it — unlike `conduit serve`,
# which speaks stdio to a parent process and has nothing to expose.
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY packages ./packages
COPY adapters ./adapters
RUN pnpm install --frozen-lockfile && pnpm -r build

FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY --from=build /app /app
# The panel shells out to the CLI rather than importing adapter code, so the
# CLI has to be executable in the image.
RUN chmod +x packages/cli/dist/index.js packages/panel/dist/index.js

# A container is only reachable if it binds every interface; put TLS in front.
ENV CONDUIT_PANEL_HOST=0.0.0.0 \
    CONDUIT_PANEL_PORT=7801 \
    CONDUIT_CLI=/app/packages/cli/dist/index.js \
    CONDUIT_PANEL_CONFIG=/data/panel.json \
    CONDUIT_ENV_FILE=/data/conduit.env

# A fresh named volume mounts root-owned unless the image already owns the path,
# and the panel does not run as root.
RUN mkdir -p /data && chown node:node /data

EXPOSE 7801
# No root: the panel reads a credential file and should not be able to do more.
USER node
CMD ["node", "packages/panel/dist/index.js"]
