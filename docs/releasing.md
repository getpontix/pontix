# Releasing

Pontix publishes thirteen packages to the `@pontix` npm scope:

| Package | Directory |
| --- | --- |
| `@pontix/core` | `packages/core` |
| `@pontix/mcp-runtime` | `packages/mcp-runtime` |
| `@pontix/cli` | `packages/cli` |
| `@pontix/adapter-gcal` | `adapters/gcal` |
| `@pontix/adapter-duin` | `adapters/duin` |
| `@pontix/adapter-wallapop` | `adapters/wallapop` |
| `@pontix/adapter-telegram` | `adapters/telegram` |
| `@pontix/adapter-mercadona` | `adapters/mercadona` |
| `@pontix/adapter-infojobs` | `adapters/infojobs` |
| `@pontix/adapter-renfe` | `adapters/renfe` |
| `@pontix/adapter-lupa` | `adapters/lupa` |
| `@pontix/adapter-fuel` | `adapters/fuel` |
| `@pontix/adapter-datadis` | `adapters/datadis` |
| `@pontix/adapter-alsa` | `adapters/alsa` |
| `@pontix/adapter-iryo` | `adapters/iryo` |
| `@pontix/adapter-trainline` | `adapters/trainline` |
| `@pontix/adapter-idealista` | `adapters/idealista` |
| `@pontix/adapter-fotocasa` | `adapters/fotocasa` |
| `@pontix/adapter-tecnoempleo` | `adapters/tecnoempleo` |
| `@pontix/adapter-eures` | `adapters/eures` |
| `@pontix/adapter-indeed` | `adapters/indeed` |
| `@pontix/adapter-glassdoor` | `adapters/glassdoor` |
| `@pontix/adapter-masmovil` | `adapters/masmovil` |
| `@pontix/adapter-woodpecker` | `adapters/woodpecker` |

`@pontix/panel`, `adapters/_template` and `adapters/_parked` stay `private`
and are never published.

## Versions are independent

Each package has its own version. A fix to one adapter ships as that adapter's
release alone; nothing else is bumped.

- Upstream API changed shape and the adapter had to follow: patch or minor of
  that adapter (patch if the tools it exposes are unchanged, minor if tools or
  their output gained something).
- A tool is removed or its output is changed incompatibly: minor while the
  package is `0.x`, major afterwards.
- A change to the `@pontix/core` contract (anything under `@pontix/core/adapter`
  or the runtime's use of it) is coordinated: release core first, then bump
  every package that must follow.
- Internal dependencies and peers use `workspace:^`, which pnpm rewrites to a caret range
  (`^0.1.0`) on publish. Never use `workspace:*` (it publishes an exact pin) and
  never version a package at `0.0.x` (the caret pins exactly there).

## Release by merging a PR (preferred)

`.github/workflows/release-please.yml` runs on every push to `main` and keeps
one release pull request open. It holds the version bumps and changelogs that
release-please computes from the Conventional Commits merged since the last
release. Config is in `release-please-config.json`, current versions in
`.release-please-manifest.json`.

1. Merge the release PR (its required checks run like on any other PR).
2. release-please creates a tag `@pontix/<name>@<version>` and a GitHub release
   for each package that changed.
3. The same workflow then dispatches `release.yml` (npm) and `docker.yml`
   (image) on `main`, both with `dry_run` off.
4. Approve the `npm-release` environment for each run in the Actions tab. That
   approval is still the only publish gate.

Rules that make the PR right:

- PR titles must be Conventional Commits: the squash merge uses the title as the
  commit message, and that is what release-please reads. While packages are
  `0.x`, `feat` bumps the minor and `fix` the patch; a breaking change also
  bumps the minor (`bump-minor-pre-major`). `chore`, `docs` and `ci` do not
  release by themselves.
- Packages are released independently. When `@pontix/core` is released, its
  dependents get a bump too (the `node-workspace` plugin also updates peer
  dependencies), which keeps the coordinated core releases described above.
- The panel (`@pontix/panel`) is private: it gets a version and a release so a
  panel-only change still ships, but `release.yml` never publishes it to npm.
- The Docker image has a version of its own: the repository root (`.`,
  component `pontix`, tag `pontix@<version>`) is a release-please package that
  receives every commit except those under `adapters/` (`exclude-paths`: the
  image carries no connector, so a connector change never bumps it), so any
  `feat` or `fix` in `packages/`, the Dockerfile or `docker/` bumps it. A change under another type
  (`chore`, `build`, `docs`, …) does not: to ship a Dockerfile, `docker/` or
  `compose.yaml` change on its own, give it a `fix(docker): …` title so the
  image gets a new version; running `docker.yml` by hand without one stops at
  the existing tag. The image is tagged with
  that version and rebuilt when the root itself is released (the release workflow
  dispatches `docker.yml` only then); a release of connectors alone does not
  rebuild it. The root `CHANGELOG.md` therefore lists every change that reached
  the image.
  (Until #91 the image took the `@pontix/cli` version, and a panel-only
  release pushed the same tag again with different content.) The root starts
  at 0.16.0 only so its first version (0.16.1 or 0.17.0) sorts after every
  image pushed before it; it means nothing about the CLI. The first one was 0.17.0. `bootstrap-sha` in
  `release-please-config.json` is the `main` commit the root's history starts
  at: it applies only to a component with no release yet, which is the root
  alone, and keeps its first changelog from listing all of history.
- A new package needs an entry in `release-please-config.json` and in
  `.release-please-manifest.json`, besides `pnpm release:trust` (see below).
- A connector's tile icon must show before it ships. `pnpm check:icons`
  (after `pnpm build`) fetches every `pontix.icon` the way the panel first
  does, a plain request, and fails on one that would not show; the `icons`
  workflow runs it on any PR that changes a connector's `package.json`. A site
  behind bot protection often refuses `/favicon.ico` but serves the same file
  from the static host its own `<link rel="icon">` names: use that. A refusal
  of that kind (a 403, or a web page where the image belongs) on an origin the
  connector declares in `browserOrigins` is only a warning (`browser only`):
  that icon shows once the panel's browser has passed the site's check. A
  network error or a 5xx is tried once more before it counts. In CI, which
  requests from a datacenter address that bot protection refuses far more
  often, any bot-style refusal is only a warning: run `pnpm check:icons` from
  home before releasing a connector for the verdict that matters.

### One-time setup

A pull request opened with the default `GITHUB_TOKEN` does not start workflows,
so the required checks would never run on the release PR. The workflow uses a
GitHub App token instead. Until the variable below exists the workflow skips
itself with a notice and `main` stays green.

1. Create a GitHub App owned by the `getpontix` organisation (Settings,
   Developer settings, GitHub Apps). No webhook. Repository permissions:
   Contents read and write, Pull requests read and write, Issues read and
   write, Metadata read.
2. Install it on `getpontix/pontix` only.
3. In the repository (Settings, Secrets and variables, Actions) set:
   - variable `RELEASE_APP_CLIENT_ID`: the App's client ID;
   - secret `RELEASE_APP_PRIVATE_KEY`: a private key generated for the App;
   - variable `RELEASE_BOT_LOGIN`: `<app-slug>[bot]`. The DCO check exempts
     pull requests opened by this login from this repository, because the bot
     cannot sign off its commits.

## Release from CI by hand (fallback)

Use this if the release PR flow is unavailable. `.github/workflows/release.yml`
publishes from GitHub Actions with npm Trusted
Publishing: GitHub proves the run's identity to npm (OIDC), so no npm token is
stored anywhere and no local two-factor prompt is needed.

1. Bump and commit the versions on `main` (step 2 below), and push.
2. GitHub → Actions → **release** → **Run workflow** on `main`. `dry_run` is on
   by default: the run builds, typechecks, tests and lists each tarball that
   would ship. Run it again with `dry_run` off to publish.

The workflow skips every package whose version is already on npm and publishes
in dependency order (core, runtime, adapters, cli). Adapters are discovered:
every `adapters/*` that is not `private` and not a `_` folder ships, so a new
adapter needs no workflow edit. An adapter that fails to publish (typically one
never trusted) does not hold back the others or the cli, which depends only on
core and the runtime; the run still fails at the end and names every package
that did not publish, each with npm's error code. A failure in core or the
runtime stops the run at once.

A registry 5xx, a network reset or `TLOG_CREATE_ENTRY_ERROR` (Sigstore's
transparency log failing to record the provenance) is retried once after 30
seconds; it is the service's hiccup, not a problem with the package. Before
that retry the workflow checks whether the version reached npm anyway (a 5xx or
a reset can come after the upload was accepted) and counts it as published. Only
`E404`, `E403` and `ENEEDAUTH` point at `pnpm release:trust`, since that is
what a package with no trusted publisher gets on its first publish.

**Rerunning after a failed publish.** `dry_run` is on by default, so a rerun
from the Actions tab or `gh workflow run` only rehearses unless it is turned
off. Rerun with:

```sh
gh workflow run release.yml --ref main -f dry_run=false
```

Everything already on npm is skipped, so only what failed is tried again. The
run waits for the `npm-release` approval like any other.

### The pinned dependency closure inside an adapter tarball

An adapter that has third-party dependencies ships them pinned, so the panel's
module layer can install it in a container (see "Container updates" in the panel
README). The image carries no connector and no connector library, so a connector
release, with or without dependencies, never needs a new image. `release.yml` runs `node scripts/pack-deps.mjs
<adapter dir>` before `pnpm pack` for every adapter, and fails the run if
`package/pontix-deps.json` is not in the tarball it just packed. The file is
therefore inside the package that gets its Sigstore provenance, and the
installer reads it only after verifying that.

- **Content.** The full transitive closure of the adapter's runtime
  dependencies, everything but `@pontix/core` (a peer the image provides), read
  from `pnpm-lock.yaml`: name, exact version, sha512 `integrity`, the tarball URL
  when the lockfile has one, `os`/`cpu` restrictions when it has them, and each
  package's own edges (name to exact version). An adapter with no third-party
  dependency gets an empty closure; every adapter ships the file, so its
  absence means "published before this existed".
- **Locally.** `pnpm pack:deps adapters/telegram` writes it next to the
  package.json (it is gitignored); inspect it, or `pnpm pack` the adapter and
  `tar -tzf` the result.
- **A new adapter** needs nothing but `"pontix-deps.json"` in its `files` (the
  script refuses an adapter without it, so the file cannot silently miss the
  tarball).
- **Limits.** Every package must resolve to a registry package pinned by
  integrity (no git, directory or off-registry tarball source); the installer
  refuses a library with an install script or native code to build, so a
  connector may not depend on one (Telegram used `better-sqlite3`, which it never
  needed, and dropped `@mtcute/node` for `@mtcute/core` and `@mtcute/wasm`).
  Bumping a dependency changes `pnpm-lock.yaml`; the next release of the adapter
  picks the new closure up on its own.

### Trusting the workflow (once per package)

npm keeps the trusted publisher on each package; there is no scope-wide
setting. Two npm rules shape how it is set up:

- A package must already exist on npm before it can trust a workflow.
- A new trust configuration expires if it has not published within 2 days.

`pnpm release:trust` (`scripts/npm-trust.sh`) handles both, in one go. Run it
from an interactive terminal. It first checks the npm session (`npm whoami`)
and runs `npm login` when it is missing or expired: an expired session makes a
scoped publish fail with a misleading 404. Then, for every publishable package
whose version is not on npm yet it:

1. publishes a placeholder `0.0.0-bootstrap.0` (dist-tag `bootstrap`) when the
   package does not exist on npm at all;
2. adds the trusted publisher (GitHub Actions, `getpontix/pontix`,
   `release.yml`, publish allowed). A package that already has one is
   reported by npm and skipped.

When it trusted at least one package and nothing failed, it starts
`release.yml` on `main` with `dry_run` off (`gh workflow run`), so the new
configuration does not expire unused. The run still waits for approval on the
`npm-release` environment. `NO_RELEASE=1` skips this step; without `gh` it
prints the step to do by hand.

Packages with nothing new to publish are left alone, so no configuration is
created that could expire unused. `DRY_RUN=1 pnpm release:trust` prints the
plan; directories can be passed to narrow it
(`pnpm release:trust adapters/foo`). npm asks for the second factor on the
first call and offers to skip it for the next 5 minutes.

After the workflow's first publish of a package, set its npmjs.com Settings →
Publishing access to **Require two-factor authentication and disallow tokens**.
Trusted publishing keeps working (it does not use tokens); any leaked or
forgotten token can no longer publish it. Provenance attestations are generated
only while the repository is public.

Adding an adapter, end to end: create it, bump nothing else, commit and push,
`pnpm release:trust` (it starts the workflow), approve the run, harden
Publishing access.

## Who approves a release

Anyone can propose a connector; only the maintainer decides what is published
under `@pontix`. Three gates hold that, each enforced by GitHub, not by
convention:

1. **Merging.** `.github/CODEOWNERS` names the maintainer for every path, and
   the `main` ruleset requires a pull request with code owner review. A
   contributor's adapter reaches `main` only after the maintainer approves the
   PR.
2. **Publishing.** The release job runs in the `npm-release` environment, whose
   required reviewer is the maintainer: the run stops before it publishes and
   waits for **Approve** in the Actions tab. Only people with write access can
   start the workflow at all.
3. **A new package name.** npm only lets an existing package trust the
   workflow, so the first release of a new adapter needs the maintainer's
   `pnpm release:trust` with their own two-factor login (see above). CI cannot
   create a package by itself, by design: that would need an npm token stored
   in GitHub.

GitHub enforces the ruleset and environment reviewers only on public
repositories or paid plans. While the repository is private on the free plan,
gates 1 and 2 are prepared but not active, and the effective gate is that only
the maintainer has write access. Switch them on when the repository goes
public:

```sh
# Environment: the maintainer must approve each publish.
gh api -X PUT repos/getpontix/pontix/environments/npm-release \
  -F "reviewers[][type]=User" -F "reviewers[][id]=$(gh api users/angeltonio -q .id)" \
  -F "deployment_branch_policy[protected_branches]=false" \
  -F "deployment_branch_policy[custom_branch_policies]=true"
gh api -X POST repos/getpontix/pontix/environments/npm-release/deployment-branch-policies \
  -f name=main
```

Then add a branch ruleset on `main` (Settings → Rules): require a pull request,
require review from Code Owners, block force pushes. Add the maintainer as a
bypass actor only if direct maintenance pushes to `main` should stay possible.

Adapters published by other people under their own npm scope are a separate,
later step: they install like any adapter, and the panel catalog marks which
ones the maintainer has verified.

## Release from a terminal

1. Be on `main` with a clean working tree, up to date with `origin`.
2. Bump the version of each package that changed:

   ```sh
   pnpm --filter @pontix/adapter-duin version patch   # or minor
   ```

   Editing `version` in the package's `package.json` is equivalent. Commit the
   bump (`chore(release): adapter-duin 0.1.1`).
3. Build and test everything:

   ```sh
   pnpm -r build && pnpm -r typecheck && pnpm -r test
   ```

4. Publish:

   ```sh
   pnpm -r publish --access public --publish-branch main
   ```

   pnpm skips every package whose version already exists on the registry, so
   unchanged packages are left alone, and publishes in dependency order. By
   default pnpm refuses to publish unless the branch is the publish branch
   (`master` by default, hence `--publish-branch main`), the tree is
   clean and the branch is up to date. `--no-git-checks` turns all three checks
   off; use it only deliberately, never to publish uncommitted work.
5. Tag and push: `git tag <package>@<version>` and `git push --tags`.

Preview any publish without sending anything with `--dry-run`:

```sh
pnpm -r publish --dry-run --publish-branch main
```

## First time

Log in as a member of the `pontix` npm org with publish rights, then run the
command above from an interactive terminal. npm requires two-factor
authentication to publish: with an authenticator app pass `--otp <code>`; with
a security key npm opens the browser to confirm, which does not work from a
non-interactive shell. New packages go through npm's staged publishing, which
first creates a `0.0.0-stage` placeholder version and then the real one.

```sh
npm login
npm whoami
```

`--access public` is required on the first publish of a scoped package; each
manifest also sets `publishConfig.access`.

## Publishing the Docker image

The image `ghcr.io/getpontix/pontix` (the panel and `pontix serve --http`, with
no connector: those come from npm) is published by `.github/workflows/docker.yml`,
by hand, and only from `main`. The release PR flow dispatches it for you when the
image's own version was released, not for a connector-only release. Before that,
every pull request and push to `main` runs the `docker-e2e` job in `ci.yml`
(`scripts/e2e-docker.sh`), which starts the built image with `compose.yaml`,
checks the panel, the MCP endpoint and the sign-in browser's password, and
installs the official `renfe` connector from the real npm registry through the
panel to prove the empty image gets its connectors (so that job needs network
access to `registry.npmjs.org` and `tuf-repo-cdn.sigstore.dev`).

A release that moves `@pontix/core` to a new minor has no connector on npm that
fits it until `release.yml` publishes. On that release PR, and on `main` until the
publish finishes, `docker-e2e` skips the connector part with a warning. It does so
only when the panel refuses the connector as incompatible and npm does not list
this commit's version of `@pontix/core` or `@pontix/adapter-renfe`; an incompatible
connector that is already published still fails. `docker.yml` then runs the whole
test, with nothing skipped, before it pushes: its `e2e` job waits up to an hour for
those packages to be on npm, and the publish job needs it green. So approve the
`release.yml` run first; the image's approval request appears after the test passes.

1. GitHub, Actions, **docker**, **Run workflow** on `main`. `dry_run` is on by
   default: it builds linux/amd64 and linux/arm64 and pushes nothing. Run it
   first.
2. Run it again with `dry_run` off. After the `e2e` job passes, the publish job waits for approval of the
   `npm-release` environment, the same gate as the npm packages. It pushes the
   image version (root `package.json`), `sha-<commit>` and `latest`, with
   provenance and an SBOM, and labels the CLI and panel versions it carries.
   It refuses to push a version tag that already exists: a version names one
   set of bytes for good. A re-run from the same commit (the tag's
   `org.opencontainers.image.revision` label) does not rebuild, since a rebuild
   is not byte-identical: it points `sha-<commit>` and `latest` at the image
   that exists, which is all a run that stopped partway can have left undone.
3. After the **first** push only, make the package public: the organisation's
   Packages settings, `pontix`, Package settings, Change visibility. GHCR creates
   it private, and until it is public `docker compose pull` fails for everyone.

A pull request that touches the Dockerfile, `docker/`, `compose.yaml`, `packages/`
or the workflow builds the image without pushing it. `adapters/` is not on that
list: no connector is in the image.

## What ships

Each tarball holds `dist/`, `mappers.json` (adapters only), `README.md`,
`LICENSE` and `package.json`; test files and fixtures are excluded by
`tsconfig.build.json`. Check with `pnpm pack` in a package directory and
`tar -tzf` on the result before the first release of a new package.
