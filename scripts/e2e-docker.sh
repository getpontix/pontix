#!/usr/bin/env bash
# End-to-end test of the Docker stack: builds the image from this checkout,
# starts compose.yaml (plus compose.e2e.yaml) under a throwaway project name and
# checks what an operator relies on. Nothing signs in to anything.
#
# It runs two stacks: one with a passphrase (the path an existing install
# keeps), and beside it one with no variable at all (the zero-config path: the
# setup code is read from the log, the owner account is created and survives a
# restart, and deleting its file is the way back in). The zero-config checks
# need no npm registry. The setup code and the passwords are never printed.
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
# 17800 (MCP), 17801 (panel), 13000 and 13001 (sign-in browser) for the
# passphrase stack, and 17802 and 17803 for the zero-config one; override with
# E2E_MCP_PORT, E2E_PANEL_PORT, PONTIX_BROWSER_PORT, PONTIX_BROWSER_HTTPS_PORT,
# E2E_ZERO_MCP_PORT, E2E_ZERO_PANEL_PORT.
# PROJECT sets the compose project name and must start with pontix-e2e-; the
# stacks (the second is PROJECT-zero) and their volumes are always removed on exit.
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

# The zero-config stack: its own project and ports, and no variable. An empty
# env file and empty values stop a `.env` in the checkout from leaking in, so
# this really is what a first-time user gets. Only the `pontix` service runs.
zero_project="$project-zero"
zero_mcp_port="${E2E_ZERO_MCP_PORT:-17802}"
zero_panel_port="${E2E_ZERO_PANEL_PORT:-17803}"
zero() {
  E2E_MCP_PORT="$zero_mcp_port" E2E_PANEL_PORT="$zero_panel_port" \
    PONTIX_PANEL_PASSPHRASE='' PONTIX_PANEL_SECURE_COOKIES='' PONTIX_PANEL_PUBLIC_URL='' PONTIX_ICON_DIR='' \
    docker compose --env-file /dev/null -p "$zero_project" -f compose.yaml -f compose.e2e.yaml "$@"
}

failed=0
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] || [ "$failed" -ne 0 ]; then
    echo "--- compose ps ---"
    compose ps -a || true
    echo "--- compose logs (last 200 lines per service) ---"
    compose logs --no-color --tail 200 || true
  fi
  # Its log holds the setup code: the code is hidden before anything is shown.
  if [ "$status" -ne 0 ] || [ "$failed" -ne 0 ]; then
    echo "--- zero-config stack logs (last 200 lines, setup code hidden) ---"
    zero logs --no-color --tail 200 2>&1 | sed -E 's/(Setup code: +)[A-Za-z0-9-]+/\1<hidden>/' || true
  fi
  zero down -v --remove-orphans || true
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
# The browser image applies the password from the file while it starts, and
# can report healthy a moment before it does: try again on any answer but 200
# (or none) for about 30 seconds before calling it a failure. `|| true` keeps a
# refused connection from ending the script under `set -e`.
viewer_attempts=15
viewer_interval=2
viewer_code=""
for attempt in $(seq 1 "$viewer_attempts"); do
  viewer_code="$(printf 'user = "pontix:%s"\n' "$password" | code -K - "$viewer" || true)"
  [ "$viewer_code" = 200 ] && break
  [ "$attempt" -lt "$viewer_attempts" ] && sleep "$viewer_interval"
done
check "sign-in browser returns 200 with the generated password" 200 "$viewer_code"

# ---- A passphrase never reaches the MCP server --------------------------------

# Which processes of the container hold the passphrase in their environment. The
# entrypoint and the panel do; `pontix serve` must not. `/proc` is read from
# inside the container, and only the command lines are brought out.
# shellcheck disable=SC2016 # the variables are the container shell's, not ours
holders="$(compose exec -T pontix sh -c '
  for p in /proc/[0-9]*; do
    if tr "\0" "\n" <"$p/environ" 2>/dev/null | grep -q "^PONTIX_PANEL_PASSPHRASE="; then
      tr "\0" " " <"$p/cmdline"; echo
    fi
  done')"
case "$holders" in
  *"panel/dist/index.js"*) pass "the panel holds the passphrase" ;;
  *) fail "the panel holds the passphrase (no process holds it: the probe is broken)" ;;
esac
# The server must be there to be checked, or the next check proves nothing.
# shellcheck disable=SC2016 # expanded by the container's shell
servers="$(compose exec -T pontix sh -c '
  for p in /proc/[0-9]*; do
    if [ -r "$p/environ" ]; then tr "\0" " " <"$p/cmdline"; echo; fi
  done' | grep -c 'cli/dist/index.js serve' || true)"
if [ "$servers" -ge 1 ]; then pass "the MCP server process is running and readable"; else fail "the MCP server process is running and readable"; fi
case "$holders" in
  *"cli/dist/index.js serve"*) fail "the MCP server process does not receive the passphrase" ;;
  *) pass "the MCP server process does not receive the passphrase" ;;
esac

# ---- Zero-config start: no variable, an account made from the page -----------

echo "Starting the zero-config stack as project $zero_project (no variable set)"
zero up -d --build --wait --wait-timeout 420 pontix
check "zero-config: pontix is healthy with no variable" "pontix=healthy" \
  "$(zero ps --format '{{.Service}}={{.Health}}' pontix)"

# The default icon volume must be writable by the container user, or every
# connector shows a letter instead of its logo.
if zero exec -T pontix sh -c 'touch /icons/.e2e && rm /icons/.e2e'; then
  pass "zero-config: the panel can store connector icons"
else
  fail "zero-config: the panel can store connector icons"
fi

zp="http://127.0.0.1:$zero_panel_port"
zjar="$icons/zero-cookies.txt"
zero_password="e2e-zero-password-$$-$RANDOM"
zero_username="owner"
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$zero_password"; fi

# The setup code in the log, read last-first so a restart's new code is the one
# used. Printed nowhere; masked in CI as soon as it is known.
setup_code() {
  zero logs --no-color --no-log-prefix pontix 2>/dev/null | sed -n 's/.*Setup code: *//p' | tail -n 1 | tr -d '\r '
}
setup_blocks() { zero logs --no-color --no-log-prefix pontix 2>/dev/null | grep -c 'FIRST-RUN SETUP' || true; }
zero_wait_healthy() {
  local _
  for _ in $(seq 1 60); do
    [ "$(zero ps --format '{{.Health}}' pontix)" = "healthy" ] && return 0
    sleep 2
  done
  return 1
}
# The body goes to curl on stdin. (jq still takes the throwaway values as
# arguments; they guard nothing outside this run.) Sends the panel's own Origin, as the page does.
zpost() {
  local path="$1" body="$2"
  shift 2
  printf '%s' "$body" | curl -sS --max-time 20 -H 'Content-Type: application/json' -H "Origin: $zp" -d @- "$@" "$zp$path"
}
zlogin() {
  zpost /api/login "$(jq -cn --arg u "$zero_username" --arg p "$1" '{username:$u,password:$p}')" \
    -o /dev/null -w '%{http_code}'
}

check "zero-config: the log shows one setup block" 1 "$(setup_blocks)"
# The default compose ports: the address in the block is the one to open.
# Not `grep -q`: it stops at the match, and with pipefail the cut pipe is a failure.
if zero logs --no-color --no-log-prefix pontix 2>/dev/null | grep 'Open http://localhost:7801 and create your account' >/dev/null; then
  pass "zero-config: the setup block names http://localhost:7801"
else
  fail "zero-config: the setup block names http://localhost:7801"
fi
zero_code="$(setup_code)"
if [ -z "$zero_code" ]; then
  echo "could not read the setup code from the log" >&2
  exit 1
fi
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$zero_code"; fi

check "zero-config: the page answers before setup" 200 "$(code "$zp/")"
check "zero-config: the session reports the setup door" "setup" "$(curl -sS --max-time 20 "$zp/api/session" | jq -r .door)"
check "zero-config: the API refuses everything else before setup" 401 "$(code "$zp/api/modules")"
check "zero-config: a wrong setup code is refused" 401 \
  "$(zpost /api/setup "$(jq -cn --arg u "$zero_username" --arg p "$zero_password" '{code:"AAAA-AAAA-AAAA-AAAA-AAAA",username:$u,password:$p}')" -o /dev/null -w '%{http_code}')"
check "zero-config: sign-in is refused before an account exists" 401 "$(zlogin "$zero_password")"
check "zero-config: setup with the code from the log succeeds" 200 \
  "$(zpost /api/setup "$(jq -cn --arg c "$zero_code" --arg u "$zero_username" --arg p "$zero_password" '{code:$c,username:$u,password:$p}')" -c "$zjar" -o /dev/null -w '%{http_code}')"
check "zero-config: the new session can use the API" 200 "$(code -b "$zjar" "$zp/api/modules")"
check "zero-config: a second setup is refused" 409 \
  "$(zpost /api/setup "$(jq -cn --arg c "$zero_code" --arg u "$zero_username" --arg p "$zero_password" '{code:$c,username:$u,password:$p}')" -o /dev/null -w '%{http_code}')"
check "zero-config: sign-in works with the new account" 200 "$(zlogin "$zero_password")"
check "zero-config: a wrong password is refused" 401 "$(zlogin "wrong-$zero_password")"
check "zero-config: the account file is private and owned by the container user" "600 node" \
  "$(zero exec -T pontix stat -c '%a %U' /data/state/owner.json | tr -d '\r')"

# The account lives on the volume: a new container process still has it, asks
# for no setup and prints no code.
zero restart pontix >/dev/null
zero_wait_healthy || fail "zero-config: pontix is healthy after the restart"
check "zero-config: the account survives a restart" 200 "$(zlogin "$zero_password")"
check "zero-config: the session reports the account door after the restart" "account" \
  "$(curl -sS --max-time 20 "$zp/api/session" | jq -r .door)"
check "zero-config: no setup block is printed after the restart" 1 "$(setup_blocks)"

# The way back in after a forgotten password, as the README gives it. The new
# password goes in on stdin, never as an argument.
zero_old="$zero_password"
zero_password="e2e-zero-reset-$$-$RANDOM"
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$zero_password"; fi
if printf '%s\n' "$zero_password" | zero exec -T pontix pontix-panel reset-password >/dev/null; then
  pass "zero-config: reset-password changes the password"
else
  fail "zero-config: reset-password changes the password"
fi
check "zero-config: the new password signs in with no restart" 200 "$(zlogin "$zero_password")"
check "zero-config: the forgotten password no longer signs in" 401 "$(zlogin "$zero_old")"
check "zero-config: the session made before the reset is closed" 401 "$(code -b "$zjar" "$zp/api/modules")"

# The way back in when the account file itself is unusable: remove it, restart,
# read the new code.
zero exec -T pontix rm /data/state/owner.json
zero restart pontix >/dev/null
zero_wait_healthy || fail "zero-config: pontix is healthy after the recovery restart"
check "zero-config: removing the account file and restarting reopens setup" "setup" \
  "$(curl -sS --max-time 20 "$zp/api/session" | jq -r .door)"
check "zero-config: the old password no longer signs in" 401 "$(zlogin "$zero_password")"
check "zero-config: the recovery prints a new setup block" 2 "$(setup_blocks)"
zero_code="$(setup_code)"
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$zero_code"; fi
zero_password="e2e-zero-again-$$-$RANDOM"
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then echo "::add-mask::$zero_password"; fi
check "zero-config: a new account can be made with the new code" 200 \
  "$(zpost /api/setup "$(jq -cn --arg c "$zero_code" --arg u "$zero_username" --arg p "$zero_password" '{code:$c,username:$u,password:$p}')" -o /dev/null -w '%{http_code}')"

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
