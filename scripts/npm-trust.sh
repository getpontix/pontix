#!/usr/bin/env bash
# Lets the release workflow publish every package that is about to ship.
#
# For each publishable package whose version is not on npm yet:
#   - a package that does not exist on npm gets a placeholder version
#     (`0.0.0-bootstrap.0`, dist-tag `bootstrap`), because npm only lets an
#     existing package trust a workflow;
#   - the package gets a trusted publisher: GitHub Actions, getpontix/pontix,
#     release.yml, publish allowed. npm refuses a second one, so a package that
#     is already trusted is reported and left as it is.
# Packages with nothing new to publish are not touched.
#
# npm expires a trusted publisher configuration that has not published within
# 2 days, which is why only packages about to ship are touched. Run the
# release workflow right after this script.
#
# Publishable means the same as in .github/workflows/release.yml: core,
# mcp-runtime and cli, plus every adapter that is not private and not a `_`
# folder.
#
# It signs in to npm first when the session is missing, and when it trusted a
# package it starts release.yml (dry_run off), which still waits for approval.
#
# Usage (interactive terminal; npm asks for the second factor):
#   scripts/npm-trust.sh               # every package that would ship
#   scripts/npm-trust.sh adapters/foo  # only these directories
#   DRY_RUN=1 scripts/npm-trust.sh     # print the plan, change nothing
#   NO_RELEASE=1 scripts/npm-trust.sh  # trust only, do not start the workflow
set -euo pipefail

REPO="getpontix/pontix"
WORKFLOW="release.yml"
NPM11="npm@11.15.0" # `npm trust` needs 11.15.0 or later; exact, as it runs with publish rights

root="$(git rev-parse --show-toplevel)"
cd "$root"

dry_run() { [ "${DRY_RUN:-}" = "1" ]; }

# An expired npm session makes a scoped publish answer a misleading 404, so
# check the login first and sign in here when it is missing.
if ! dry_run; then
  if ! who="$(npm whoami 2>/dev/null)"; then
    echo "Not logged in to npm (or the session expired): signing in."
    npm login
    who="$(npm whoami)"
  fi
  echo "npm user: $who"
fi
npm11() { pnpm dlx "$NPM11" "$@"; }
field() { node -p "require('./$1/package.json').$2 ?? ''"; }

# Whether npm has this spec: "yes", "no" (a 404), or the script stops. Any
# other failure (network, rate limit, auth) must never read as "absent": that
# would publish a placeholder onto a package that exists, and npm never lets a
# version number be reused.
on_npm() {
  local out
  if out="$(npm view "$1" version 2>&1)"; then
    echo yes
  else
    case "$out" in
      *E404*) echo no; return ;;
    esac
    printf 'Could not ask npm about %s:\n%s\n' "$1" "$out" >&2
    exit 1
  fi
}

tmp=""
trap '[ -n "$tmp" ] && rm -rf "$tmp"' EXIT

dirs=()
if [ "$#" -gt 0 ]; then
  dirs=("$@")
else
  dirs=(packages/core packages/mcp-runtime packages/cli)
  for manifest in adapters/*/package.json; do
    dir="${manifest%/package.json}"
    case "$(basename "$dir")" in _*) continue ;; esac
    [ "$(field "$dir" private)" = "true" ] && continue
    dirs+=("$dir")
  done
fi

trusted=()
already=()
failed=()
for dir in ${dirs[@]+"${dirs[@]}"}; do
  name="$(field "$dir" name)"
  version="$(field "$dir" version)"
  if [ "$(field "$dir" private)" = "true" ]; then
    echo "skip $name: private"
    continue
  fi

  # Assigned, not tested inline: `set -e` stops the script on a failed
  # assignment, but not on a failed substitution inside a test.
  version_state="$(on_npm "$name@$version")"
  if [ "$version_state" = "yes" ]; then
    echo "skip $name: $version is already on npm, nothing to release"
    continue
  fi

  bootstrapped=false
  package_state="$(on_npm "$name")"
  if [ "$package_state" = "no" ]; then
    echo "$name is not on npm yet: placeholder 0.0.0-bootstrap.0 so it can trust the workflow"
    if dry_run; then
      echo "  would publish the placeholder"
    else
      tmp="$(mktemp -d)"
      node -e '
        const [name, out, dir] = process.argv.slice(1);
        const src = require("./" + dir + "/package.json");
        const placeholder = {
          name,
          version: "0.0.0-bootstrap.0",
          description: "Placeholder so the release workflow can publish this package. Install a real version.",
          license: src.license,
          repository: src.repository,
          publishConfig: { access: "public" },
        };
        require("node:fs").writeFileSync(out + "/package.json", JSON.stringify(placeholder, null, 2) + "\n");
      ' "$name" "$tmp" "$dir"
      (cd "$tmp" && npm publish --access public --tag bootstrap)
      rm -rf "$tmp"
      tmp=""
      bootstrapped=true
    fi
  fi

  echo "trust $name -> $REPO/.github/workflows/$WORKFLOW"
  if dry_run; then
    echo "  would run: npm trust github $name --repo $REPO --file $WORKFLOW --allow-publish --yes"
    continue
  fi
  # A package published seconds ago may not be visible to the trust endpoint
  # yet, so a fresh one gets a few tries.
  attempts=1
  $bootstrapped && attempts=4
  result=failed
  for try in $(seq 1 "$attempts"); do
    # npm's output is shown as it runs and kept, to tell "already trusted" apart.
    log="$(mktemp)"
    if npm11 trust github "$name" --repo "$REPO" --file "$WORKFLOW" --allow-publish --yes 2>&1 | tee "$log"; then
      result=trusted
    elif grep -q "E409" "$log"; then
      # npm refuses a second trusted publisher with a 409: this package already
      # has one, which is what an existing package normally looks like.
      result=already
    fi
    rm -f "$log"
    [ "$result" != failed ] && break
    [ "$try" -lt "$attempts" ] && sleep 10
  done
  case "$result" in
    trusted) trusted+=("$name") ;;
    already) already+=("$name") ;;
    *) failed+=("$name") ;;
  esac
  sleep 2 # npm asks for a pause between calls to avoid rate limiting
done

echo
if [ "${#trusted[@]}" -gt 0 ]; then
  echo "Trusted: ${trusted[*]}"
  echo "The release workflow (dry_run off) must run within 2 days, or npm expires these configurations."
  echo "After it publishes, on npmjs.com set each package's Settings > Publishing access to"
  echo "\"Require two-factor authentication and disallow tokens\": the workflow keeps working, tokens stop."
fi
if [ "${#already[@]}" -gt 0 ]; then
  echo "Already trusted, left as they are: ${already[*]}"
  echo "If a release then fails with a 404 for one of them, its configuration may point at an"
  echo "old repository: check with pnpm dlx $NPM11 trust list <package>, revoke it and run this again."
fi
if [ "${#failed[@]}" -gt 0 ]; then
  echo "npm did not add a trusted publisher for: ${failed[*]} (see npm's message above)."
  echo "The release workflow cannot publish them. Check with: pnpm dlx $NPM11 trust list <package>"
  exit 1
fi

# Start the release right away so the new trust does not expire unused. It
# still waits for the maintainer's approval on the npm-release environment.
# NO_RELEASE=1 skips this step.
if [ "${#trusted[@]}" -gt 0 ] && [ "${NO_RELEASE:-}" != "1" ]; then
  if command -v gh >/dev/null 2>&1; then
    echo
    echo "Starting $WORKFLOW (dry_run off) on main; approve it in the Actions tab."
    gh workflow run "$WORKFLOW" --repo "$REPO" --ref main -f dry_run=false
  else
    echo "gh is not installed: run $WORKFLOW from the Actions tab with dry_run off."
  fi
fi
