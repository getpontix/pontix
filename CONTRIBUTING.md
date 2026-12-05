# Contributing

## Adding a connector

Start at [docs/adapter-guide.md](docs/adapter-guide.md). It is the whole
process, checklist included.

## Ground rules

1. Read-only first. A write-capable tool needs a clear justification in the PR.
2. Never commit credentials, tokens, cookies, or session dumps. Fixtures must
   be scrubbed.
3. Adapters may not depend on each other. Shared behaviour belongs in
   `@pontix/core`.
4. Adapters may not import the MCP SDK.
5. Keep the default rate limit low. Politeness towards upstreams is a feature.

## Development

Node comes from `.tool-versions` (22.22.1). `pnpm@9.12` refuses to run on
anything below Node 22.13, so use a version manager rather than your system Node.
`.tool-versions` is read by asdf and mise; on Windows, pin the same version with
nvm-windows or volta.

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

CI runs exactly these four commands on every push to `main` and every pull
request (`.github/workflows/ci.yml`), on Node 20 and 24, with no secrets. Tests run
offline against each adapter's recorded responses in `__fixtures__`, so a
connector's tests must pass without an account or a network.

## Before your first pull request

Sign off every commit. Pontix takes contributions under the
[Developer Certificate of Origin](https://developercertificate.org/) (DCO 1.1):
a short statement that you wrote the change, or have the right to submit it,
under the project's licence. There is nothing to sign and no form.

```bash
git commit -s -m "feat(adapter): add the example connector"
```

`-s` adds a `Signed-off-by: Your Name <you@example.com>` line, taken from your
git configuration. If you forgot it, `git commit --amend -s` fixes the last
commit, and `git rebase --signoff main` fixes a whole branch. A commit without
the line cannot be merged.

You keep the copyright in what you write, and you may use your own work anywhere
else under any terms. Your contribution is licensed under AGPL-3.0-only like the
rest of the project. [LICENSING.md](LICENSING.md) explains the licence.

Issues, bug reports and suggestions need no sign-off, and are just as useful.

**Know what you are contributing to.** Every line here is AGPL-3.0 and stays
free, connectors included. No feature is withheld and nothing is sold.

## Where things go

- **Discussions** for questions, ideas and connector brainstorming:
  <https://github.com/getpontix/pontix/discussions>.
- **Issues** for actionable work, through the forms: bug report, connector
  request or feature request. Blank issues are disabled.
- **Pull requests** link to an issue (`Closes #123`) and follow the template.
- Pull requests are **squash-merged**, and the PR title becomes the commit
  message, so write it as a [Conventional Commit](https://www.conventionalcommits.org/).
- An automated **DCO check** fails any pull request with a commit that lacks a
  matching `Signed-off-by:` line; see [Before your first pull request](#before-your-first-pull-request).

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

### Why the PR title matters

Release-please reads the squash-merged commit message, and therefore the PR
title, to calculate each affected package's next version and write its changelog.

- `fix:` bumps the patch version.
- `feat:` bumps the minor version.
- `!` after the type or scope, or a `BREAKING CHANGE:` footer, marks a breaking
  release. While packages are on `0.x`, the repository's `bump-minor-pre-major`
  setting means this also produces a minor version bump.
- `docs:`, `chore:`, `test:` and `ci:` do not trigger a release by themselves.
- The scope identifies the package or area in the changelog. For example,
  `feat(wallapop): add a search filter` attributes the entry to the Wallapop
  adapter.

Use the package or area name as the scope when one applies. See
[docs/releasing.md](docs/releasing.md) for the full release flow, including
independent package versions and dependency updates.

## Pull requests

- One connector or one concern per PR.
- A connector under `@pontix` is published only after the maintainer approves
  the PR and the release; see [docs/releasing.md](docs/releasing.md#who-approves-a-release).
- Mapper changes need fixture updates in the same PR.
- If you change the adapter contract in `@pontix/core`, update
  `docs/architecture.md` and every affected adapter in the same PR.

## Removing a connector

If a service objects to a connector, it is removed without argument. That is
the deal that keeps this project viable.
