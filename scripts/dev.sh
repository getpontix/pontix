#!/usr/bin/env bash
# Runs the compose stack with this checkout's engine and connectors, and keeps
# both up to date while you work (see compose.dev.yaml).
#  1. Installs and builds the workspace once, so every adapter has a dist/ to
#     mount (a pull or a branch switch may have changed the dependencies).
#  2. Recompiles the adapters on every change (tsc --watch, on the host), and
#     restarts the container when their dist/ changes (scripts/dev-restart.mjs).
#  3. Runs `docker compose watch`, which rebuilds the image when packages/
#     changes.
# No environment variable is needed. On the first start read the panel's setup
# code with `docker compose -f compose.yaml -f compose.dev.yaml logs pontix`.
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm install --frozen-lockfile
pnpm -r build

# On exit, stop the whole process group: `pnpm --parallel exec` starts one
# `tsc --watch` per adapter as its own children, which a kill of pnpm misses.
trap 'trap - EXIT INT TERM; kill 0 2>/dev/null || true' EXIT INT TERM

pnpm --filter './adapters/**' --parallel exec \
  tsc -p tsconfig.build.json --watch --preserveWatchOutput &
node scripts/dev-restart.mjs &

# In the background with `wait`, so a signal runs the trap at once: bash defers
# traps until a foreground command returns.
docker compose -f compose.yaml -f compose.dev.yaml watch &
wait $!
