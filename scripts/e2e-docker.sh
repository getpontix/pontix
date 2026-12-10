#!/usr/bin/env bash
# End-to-end test of the Docker stack: builds the image from this checkout,
# starts compose.yaml (plus compose.e2e.yaml) under a throwaway project name and
# checks what an operator relies on. Nothing signs in to anything.
#
#   scripts/e2e-docker.sh
#
# Needs Docker with Compose 2.24 or later, and curl. Ports used on 127.0.0.1:
# 17800 (MCP), 17801 (panel), 13000 and 13001 (sign-in browser); override with
# E2E_MCP_PORT, E2E_PANEL_PORT, PONTIX_BROWSER_PORT, PONTIX_BROWSER_HTTPS_PORT.
# PROJECT sets the compose project name and must start with pontix-e2e-; the
# stack and its volumes are always removed on exit.
set -euo pipefail

cd "$(dirname "$0")/.."

project="${PROJECT:-pontix-e2e-$$}"
# Teardown runs `down -v`, so only ever touch a throwaway project.
case "$project" in
  pontix-e2e-*) ;;
  *) echo "PROJECT must start with pontix-e2e- (got '$project'): teardown deletes its volumes" >&2; exit 2 ;;
esac
mcp_port="${E2E_MCP_PORT:-17800}"
panel_port="${E2E_PANEL_PORT:-17801}"
viewer_port="${PONTIX_BROWSER_PORT:-13000}"
icons="$(mktemp -d)"
# The container runs as uid 1000 and the panel writes connector icons there.
chmod 777 "$icons"

export E2E_MCP_PORT="$mcp_port" E2E_PANEL_PORT="$panel_port"
export PONTIX_BROWSER_PORT="$viewer_port" PONTIX_BROWSER_HTTPS_PORT="${PONTIX_BROWSER_HTTPS_PORT:-13001}"
export PONTIX_ICON_DIR="$icons"
export PONTIX_PANEL_PASSPHRASE="e2e-throwaway-passphrase"
export PONTIX_PANEL_SECURE_COOKIES=false

compose() { docker compose -p "$project" -f compose.yaml -f compose.e2e.yaml "$@"; }

failed=0
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] || [ "$failed" -ne 0 ]; then
    echo "--- compose ps ---"
    compose ps -a || true
    echo "--- compose logs (last 200 lines per service) ---"
    compose logs --no-color --tail 200 || true
  fi
  compose down -v --remove-orphans || true
  rm -rf "$icons" || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

pass() { echo "ok   $1"; }
fail() { echo "FAIL $1" >&2; failed=1; }
# check "name" expected actual
check() { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1 (expected $2, got $3)"; fi; }

echo "Building the image and starting the stack as project $project"
# --wait returns once every service is healthy; the sign-in browser waits for
# `pontix` to be healthy first, so this covers both. The first pull of the
# browser image is large.
compose up -d --build --wait --wait-timeout 420

health="$(compose ps --format '{{.Service}}={{.Health}}' pontix)"
check "pontix service is healthy" "pontix=healthy" "$health"

# Secrets: read from the container, masked for CI, never printed.
token="$(compose exec -T pontix cat /data/key/http-token | tr -d '\r\n')"
password="$(compose exec -T pontix cat /browser-auth/password)"
if [ -z "$token" ] || [ -z "$password" ]; then
  echo "could not read the generated MCP token or sign-in browser password" >&2
  exit 1
fi
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  echo "::add-mask::$token"
  echo "::add-mask::$password"
fi

# The status code of a request. Credentials go through curl's config on stdin
# (-K -), so they never appear in a process list.
code() { curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$@"; }

check "panel answers on /" 200 "$(code "http://127.0.0.1:$panel_port/")"
check "MCP /health answers without a token" 200 "$(code "http://127.0.0.1:$mcp_port/health")"

initialize='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"pontix-e2e","version":"0"}}}'
mcp_url="http://127.0.0.1:$mcp_port/mcp"
json_headers=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream')

check "MCP rejects a request without the token" 401 \
  "$(code -X POST "${json_headers[@]}" -d "$initialize" "$mcp_url")"
reply="$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
  curl -sS --max-time 20 -K - "${json_headers[@]}" -d "$initialize" "$mcp_url")"
# The reply is JSON or a single SSE event, depending on the transport.
if printf '%s' "$reply" | grep -q '"serverInfo"'; then
  pass "MCP answers initialize"
else
  fail "MCP answers initialize (no serverInfo in the reply)"
fi

viewer="http://127.0.0.1:$viewer_port/"
check "sign-in browser returns 401 without credentials" 401 "$(code "$viewer")"
check "sign-in browser returns 401 with a wrong password" 401 \
  "$(printf 'user = "pontix:wrong-%s"\n' "$$" | code -K - "$viewer")"
check "sign-in browser returns 200 with the generated password" 200 \
  "$(printf 'user = "pontix:%s"\n' "$password" | code -K - "$viewer")"

if [ "$failed" -ne 0 ]; then
  echo "Docker stack end-to-end test FAILED" >&2
  exit 1
fi
echo "Docker stack end-to-end test passed"
