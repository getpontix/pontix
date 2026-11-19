#!/usr/bin/env bash
# Lets the release workflow publish every package that is about to ship.
#
# For each publishable package (not `private`) whose version is not on npm yet:
#   - a package that does not exist on npm gets a placeholder version
#     (`0.0.0-bootstrap.0`, dist-tag `bootstrap`), because npm only lets an
#     existing package trust a workflow;
#   - a package with no trusted publisher gets one: GitHub Actions,
#     getpontix/pontix, release.yml, publish allowed.
# Packages already trusted, or with nothing new to publish, are left alone.
#
# npm expires a trusted publisher configuration that has not published within
# 2 days, which is why only packages about to ship are touched. Run the
# release workflow right after this script.
#
# Usage (interactive terminal, logged in to npm with 2FA):
#   scripts/npm-trust.sh               # every package that would ship
#   scripts/npm-trust.sh adapters/foo  # only these directories
#   DRY_RUN=1 scripts/npm-trust.sh     # print what would be done
set -euo pipefail

REPO="getpontix/pontix"
WORKFLOW="release.yml"
NPM11_SPEC="npm@^11.15.0" # `npm trust` needs 11.15.0 or later

root="$(git rev-parse --show-toplevel)"
cd "$root"

npm11() { pnpm dlx "$NPM11_SPEC" "$@"; }
run() {
  if [ "${DRY_RUN:-}" = "1" ]; then
    echo "  would run: $*"
  else
    "$@"
  fi
}

field() { node -p "require('./$1/package.json').$2 ?? ''"; }

if [ "$#" -gt 0 ]; then
  dirs=("$@")
else
  dirs=()
  for manifest in packages/*/package.json adapters/*/package.json; do
    dir="${manifest%/package.json}"
    case "$(basename "$dir")" in _*) continue ;; esac
    [ "$(field "$dir" private)" = "true" ] && continue
    dirs+=("$dir")
  done
fi

touched=0
for dir in "${dirs[@]}"; do
  name="$(field "$dir" name)"
  version="$(field "$dir" version)"
  if [ "$(field "$dir" private)" = "true" ]; then
    echo "skip $name: private"
    continue
  fi

  if npm view "$name@$version" version >/dev/null 2>&1; then
    echo "skip $name: $version is already on npm, nothing to release"
    continue
  fi

  if ! npm view "$name" name >/dev/null 2>&1; then
    echo "$name is not on npm yet: publishing a placeholder so it can trust the workflow"
    tmp="$(mktemp -d)"
    node -e '
      const [name, out] = process.argv.slice(1);
      const src = require("./" + process.argv[3] + "/package.json");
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
    (cd "$tmp" && run npm publish --access public --tag bootstrap)
    rm -rf "$tmp"
  fi

  # Not checked beforehand: listing needs a second factor of its own. npm
  # refuses a second configuration, so an already trusted package just fails
  # here with npm's own message and the loop moves on.
  echo "trust $name -> $REPO/.github/workflows/$WORKFLOW"
  if run npm11 trust github "$name" --repo "$REPO" --file "$WORKFLOW" --allow-publish --yes; then
    touched=$((touched + 1))
  else
    echo "  npm did not add it (see above): already trusted, or not allowed. Check with: pnpm dlx $NPM11_SPEC trust list $name"
  fi
  sleep 2 # npm asks for a pause between calls to avoid rate limiting
done

if [ "$touched" -gt 0 ]; then
  echo
  echo "Run the release workflow (dry_run off) within 2 days, or npm expires these configurations."
  echo "After it publishes, on npmjs.com set each package's Settings > Publishing access to"
  echo "\"Require two-factor authentication and disallow tokens\": the workflow keeps working, tokens stop."
fi
