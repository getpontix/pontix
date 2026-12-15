#!/usr/bin/env bash
# End-to-end test of the Docker stack: builds the image from this checkout,
# starts compose.yaml (plus compose.e2e.yaml) under a throwaway project name and
# checks what an operator relies on. Nothing signs in to anything.
#
# The image ships no connector, so the test also walks the real path a connector
# takes: it installs the official `renfe` connector (anonymous, no account) from
# the npm registry through the panel, enables it, sees its tools over MCP, and
# then proves the start-up install by deleting it from the volume and restarting.
# That part needs outbound HTTPS to registry.npmjs.org and
# tuf-repo-cdn.sigstore.dev, and a published @pontix/adapter-renfe.
#
# A release that moves @pontix/core to a new minor has no connector on npm that
# fits it until it is published, so on the release PR that part cannot run: it
# is skipped, with a warning, only when the panel refuses the connector as
# incompatible AND the registry says this checkout's versions are not published.
# docker.yml runs the whole test with E2E_REQUIRE_CONNECTORS=true, which never
# skips, once npm has them and before the image is pushed.
#
#   scripts/e2e-docker.sh
#
# Needs Docker with Compose 2.24 or later, curl and jq. Ports used on 127.0.0.1:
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

# Ends the run with the verdict so far.
finish() {
  if [ "$failed" -ne 0 ]; then
    echo "Docker stack end-to-end test FAILED" >&2
    exit 1
  fi
  echo "Docker stack end-to-end test passed${1:-}"
  exit 0
}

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

# ---- Connectors come from npm, not from the image ---------------------------

# The image carries the engine only: no connector directory, and `pontix serve`
# is already up and healthy with zero connectors (checked above).
if compose exec -T pontix test -e /app/adapters; then
  fail "the image carries no /app/adapters"
else
  pass "the image carries no /app/adapters"
fi

jar="$icons/cookies.txt"
panel="http://127.0.0.1:$panel_port"
login="$(curl -sS --max-time 20 -c "$jar" -H 'Content-Type: application/json' \
  -d "{\"passphrase\":\"$PONTIX_PANEL_PASSPHRASE\"}" "$panel/api/login")"
csrf="$(printf '%s' "$login" | jq -r '.token // empty')"
if [ -z "$csrf" ]; then
  echo "could not sign in to the panel" >&2
  exit 1
fi
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$csrf"; fi
# A signed-in call to the panel's API; the CSRF header is what a write needs.
api() { curl -sS --max-time "${API_TIMEOUT:-60}" -b "$jar" -H "X-Pontix-Token: $csrf" -H 'Content-Type: application/json' "$@"; }

connector=renfe
check "no connector is installed in the empty image" 0 "$(api "$panel/api/modules" | jq '.modules | length')"
# These steps depend on the live npm registry and Sigstore (the real path), so a
# blip on a CI runner must not fail the run: five tries, backing off up to 30 s.
backoff=(5 10 20 30)
unavailable() {
  echo "FAIL $1: the npm registry (registry.npmjs.org) or Sigstore (tuf-repo-cdn.sigstore.dev) was unavailable or unreachable after 5 tries; this is the network, not the image" >&2
  failed=1
}

# True when npm's version list, which is what the panel chooses from, lacks a
# version this checkout carries: its release is not out yet. A registry that does
# not answer with a list is not proof of that.
release_pending() {
  local dir name version listed
  for dir in packages/core "adapters/$connector"; do
    name="$(jq -r .name "$dir/package.json")"
    version="$(jq -r .version "$dir/package.json")"
    listed="$(curl -fsS --max-time 20 "https://registry.npmjs.org/${name/\//%2f}" |
      jq -r --arg v "$version" '.versions | has($v)' 2>/dev/null || true)"
    if [ "$listed" = "false" ]; then
      echo "$name@$version"
      return 0
    fi
  done
  return 1
}

offered=""
for attempt in 0 1 2 3 4; do
  offered="$(api "$panel/api/catalog" | jq -r --arg id "$connector" '.connectors[] | select(.id == $id) | .install | if .kind == "unfit" then .reason else .kind end // empty' 2>/dev/null || true)"
  [ "$offered" = "layer" ] && break
  # Another try cannot change this one: the panel remembers it for minutes.
  # Other reasons (registry_unavailable) are the network's and are retried.
  [ "$offered" = "no_compatible_version" ] && break
  [ "$attempt" -lt 4 ] && sleep "${backoff[$attempt]}"
done
if [ "$offered" = "no_compatible_version" ]; then
  if [ "${E2E_REQUIRE_CONNECTORS:-false}" != "true" ] && pending="$(release_pending)"; then
    skipped="connector install not tested: $pending is not on npm yet, and no published $connector fits this image. docker.yml tests it before the image is pushed"
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::warning::$skipped"; else echo "SKIP $skipped"; fi
    finish " (connector install skipped)"
  fi
  fail "no published version of $connector fits this image's @pontix/core"
  finish
elif [ "$offered" = "layer" ]; then
  pass "the catalog offers $connector for install into the layer"
else
  unavailable "the catalog did not offer $connector (got '${offered:-nothing}')"
fi

# Installing downloads the package and verifies its signature and provenance
# (Sigstore), so it is slow the first time (the trust root is fetched). Only a
# refusal that is the network's (or no answer at all) is retried and blamed on
# the registry or Sigstore; any other refusal code fails at once, with its code
# and message, because another try cannot change it. `io` (the data volume
# is not writable) and `no_compatible_version` are not the network's, so they are
# not in the list.
network_class=" none network verifier_unavailable registry_unavailable "
installed=""
code="none"
message=""
for attempt in 0 1 2 3 4; do
  body="$(API_TIMEOUT=240 api -X POST -d '{}' "$panel/api/catalog/$connector/install" 2>/dev/null || true)"
  installed="$(printf '%s' "$body" | jq -r '.ok // false' 2>/dev/null || echo false)"
  [ "$installed" = "true" ] && break
  code="$(printf '%s' "$body" | jq -r '.error // "none"' 2>/dev/null || echo none)"
  message="$(printf '%s' "$body" | jq -r '.message // empty' 2>/dev/null || true)"
  case "$network_class" in *" $code "*) ;; *) break ;; esac
  [ "$attempt" -lt 4 ] && sleep "${backoff[$attempt]}"
done
if [ "$installed" = "true" ]; then
  pass "installing $connector from npm into the layer"
else
  case "$network_class" in
    *" $code "*) unavailable "installing $connector from npm into the layer failed ($code: ${message:-no answer})" ;;
    *) fail "installing $connector from npm into the layer was refused: $code: $message" ;;
  esac
fi
check "$connector is listed as installed" 1 "$(api "$panel/api/modules" | jq --arg id "$connector" '[.modules[] | select(.id == $id)] | length')"

api -X POST -d '{"enabled":true}' "$panel/api/modules/$connector/enabled" >/dev/null

# The server follows the panel's choice and loads the module live, with no
# restart. The number of the connector's tools on offer, 0 while it is not.
mcp_tools() {
  local session reply
  session="$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl -sS -i --max-time 20 -K - "${json_headers[@]}" -d "$initialize" "$mcp_url" 2>/dev/null |
    tr -d '\r' | sed -n 's/^[Mm]cp-[Ss]ession-[Ii]d: //p')"
  [ -n "$session" ] || { echo 0; return; }
  # The reply may be a server-sent event, which curl can end with an error
  # after the data arrived: the count is what matters, so its status is not.
  reply="$(printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl -sS --max-time 20 -K - "${json_headers[@]}" -H "Mcp-Session-Id: $session" \
      -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' "$mcp_url" 2>/dev/null || true)"
  printf '%s\n' "$reply" | sed -n 's/^data: //p;/^{/p' |
    jq -r --arg id "$connector" '[.result.tools[]?.name | select(startswith($id + "_"))] | length' 2>/dev/null | tail -n 1 || true
}
wait_for_tools() {
  local n=0 _
  for _ in $(seq 1 30); do
    n="$(mcp_tools)"
    [ "${n:-0}" -gt 0 ] && break
    sleep 2
  done
  echo "${n:-0}"
}
if [ "$(wait_for_tools)" -gt 0 ]; then pass "MCP serves $connector's tools without a restart"; else fail "MCP serves $connector's tools without a restart"; fi

# The start-up install: the connector is enabled in panel.json but gone from the
# layer (a fresh container on an old volume, say). The panel installs it again
# at start, with no click.
compose exec -T pontix rm -rf /data/modules
compose restart pontix >/dev/null
for _ in $(seq 1 60); do
  [ "$(compose ps --format '{{.Health}}' pontix)" = "healthy" ] && break
  sleep 2
done
# The restart may have ended the panel session: sign in again.
login="$(curl -sS --max-time 20 -c "$jar" -H 'Content-Type: application/json' \
  -d "{\"passphrase\":\"$PONTIX_PANEL_PASSPHRASE\"}" "$panel/api/login")"
csrf="$(printf '%s' "$login" | jq -r '.token // empty')"
if [ -z "$csrf" ]; then
  echo "could not sign in to the panel after the restart" >&2
  exit 1
fi
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$csrf"; fi
again=0
for _ in $(seq 1 60); do
  again="$(api "$panel/api/modules" 2>/dev/null | jq --arg id "$connector" '[.modules[]? | select(.id == $id)] | length' 2>/dev/null || echo 0)"
  [ "${again:-0}" -gt 0 ] && break
  sleep 5
done
check "the enabled connector is installed again at start" 1 "${again:-0}"
if [ "$(wait_for_tools)" -gt 0 ]; then pass "MCP serves $connector's tools after the start-up install"; else fail "MCP serves $connector's tools after the start-up install"; fi

finish
