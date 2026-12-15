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

A second CI job, `docker-e2e`, builds the Docker image and starts the real compose
stack under a throwaway project name. It checks that the `pontix` service becomes
healthy, the panel answers, the MCP endpoint answers `initialize` (and refuses a
request without its token), and the sign-in browser on port 3000 returns 401
without credentials and 200 with the generated password. The image ships no
connector, so it also installs the anonymous official `renfe` connector from the
real npm registry through the panel (this needs network access), checks its tools
over MCP, and checks that a deleted layer is reinstalled at start. On a release PR
whose new `@pontix/core` no published connector fits yet, that part is skipped with a
warning and runs before the image is published instead (see
[docs/releasing.md](docs/releasing.md#publishing-the-docker-image)). It signs in to
nothing. Run it yourself with `scripts/e2e-docker.sh` (needs Docker with Compose
2.24 or later, curl and jq); it uses `compose.e2e.yaml` only to move ports out of the way and always
removes the stack and its volumes. If you change `compose.yaml`, the `Dockerfile`
or `docker/entrypoint.mjs`, run it before opening the pull request.

To try your work by hand, run `pnpm dev`. It starts the compose stack from this
checkout (panel on `localhost:7801`, MCP server on `localhost:7800`) running both
the engine and the connectors you are working on, and keeps it current: a change
under `packages/`, the `Dockerfile` or the lockfile rebuilds the image, and a
change under `adapters/` is compiled on your machine and restarts the container.
The published image carries no connector and installs them from npm (#129);
`compose.dev.yaml` mounts your `adapters/` instead, where the engine finds built
connectors next to its workspace, so the panel lists and switches your local
connectors. Two limits: a connector whose npm copy in the module layer is newer
than your checkout still loads from npm, and telegram, the one connector with
third-party dependencies, starts from the mount but its tools fail, because those
dependencies are not in the image. It needs no variable: the first start prints a setup
code (`docker compose logs pontix`) and the panel at <http://localhost:7801>
creates your account from it. To sign in with a passphrase instead, put
`PONTIX_PANEL_PASSPHRASE` in your shell or in a `.env` file at the root (ignored
by git). Its data stays in the `pontix-data` volume between restarts, account
included.

Without Docker, build the workspace and run the CLI from this checkout:
`node packages/cli/dist/index.js inspect <id>` checks a connector loads and lists
its tools, and `node packages/cli/dist/index.js serve` serves it over MCP (see
`docs/adapter-guide.md`). The CLI also discovers `adapters/*` in the checkout.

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
- An automated **PR title check** fails a pull request whose title is not a
  Conventional Commit; see [Writing the PR title](#writing-the-pr-title).
- An automated **DCO check** fails any pull request with a commit that lacks a
  matching `Signed-off-by:` line; see [Before your first pull request](#before-your-first-pull-request).

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Writing the PR title

The squash-merged title is what release-please reads to pick each package's next
version and to write its changelog, so the type matters:

| Title | Effect |
| --- | --- |
| `fix: ...` | patch release |
| `feat: ...` | minor release |
| `feat!: ...` or a `BREAKING CHANGE:` footer | breaking release: a minor bump while a package is `0.x`, a major one after |
| `docs:`, `chore:`, `test:`, `ci:` | no release by themselves |

The scope names the package a change belongs to in the changelog, for example
`feat(wallapop): add the favourites tool` or `fix(panel): ...`. A CI check
(`.github/workflows/pr-title.yml`) fails a title that is not
`type(scope)?: description`. The full release flow is in
[docs/releasing.md](docs/releasing.md).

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
