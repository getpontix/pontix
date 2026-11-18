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

## Release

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
command above. With two-factor authentication on, pass `--otp <code>`.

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
