# Releasing

Pontix publishes six packages to the `@pontix` npm scope:

| Package | Directory |
| --- | --- |
| `@pontix/core` | `packages/core` |
| `@pontix/mcp-runtime` | `packages/mcp-runtime` |
| `@pontix/cli` | `packages/cli` |
| `@pontix/adapter-gcal` | `adapters/gcal` |
| `@pontix/adapter-duin` | `adapters/duin` |
| `@pontix/adapter-wallapop` | `adapters/wallapop` |

`@pontix/panel`, `@pontix/adapter-mercadona`, `adapters/_template` and
`adapters/_parked` stay `private` and are never published.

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

## Release from CI (preferred)

`.github/workflows/release.yml` publishes from GitHub Actions with npm Trusted
Publishing: GitHub proves the run's identity to npm (OIDC), so no npm token is
stored anywhere and no local two-factor prompt is needed.

1. Bump and commit the versions on `main` (step 2 below), and push.
2. GitHub → Actions → **release** → **Run workflow** on `main`. `dry_run` is on
   by default: the run builds, typechecks, tests and lists each tarball that
   would ship. Run it again with `dry_run` off to publish.

The workflow skips every package whose version is already on npm and publishes
in dependency order (core, runtime, adapters, cli).

**One-time setup, per package.** On npmjs.com, open the package → Settings →
Trusted Publisher → GitHub Actions, and enter owner `angeltonio`, repository
`pontix`, workflow `release.yml` (no environment). A new package must exist on
npm before it can trust the workflow, so its very first version is published
locally (below). Provenance attestations are generated only while the
repository is public.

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

## What ships

Each tarball holds `dist/`, `mappers.json` (adapters only), `README.md`,
`LICENSE` and `package.json`; test files and fixtures are excluded by
`tsconfig.build.json`. Check with `pnpm pack` in a package directory and
`tar -tzf` on the result before the first release of a new package.
