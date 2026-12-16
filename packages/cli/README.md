# @pontix/cli

The `pontix` command. [Pontix](https://github.com/getpontix/pontix) is a
community catalog of MCP connectors for your own accounts, mostly on services
that never shipped an official API. You bring your own credentials, the
connectors run on your machine, and your assistant gets tools such as
`gcal_list_events`.

This package is the command that serves them. Install it next to the connectors
you want.

## Install

```bash
npm install -g @pontix/cli @pontix/adapter-gcal
```

Node 20.12 or newer. Each connector is its own package, named
`@pontix/adapter-<service>`. Install connectors the same way as the CLI —
globally beside it — because `pontix` finds them next to itself, not in the
directory it is started from. Use **npm**, not `pnpm add -g`: pnpm isolates each
global package, so the CLI could not see the connectors.

If `npm install -g` fails with a permissions error, do not use `sudo`:
`npm config set prefix ~/.npm-global` and add `~/.npm-global/bin` to your
`PATH`, or install Node with nvm.

## Use

```bash
pontix --version
pontix inspect --summary             # one line per module: version, install, what it needs
pontix check <module>                # does this module's login work? (exit 1 when not)
pontix serve --env-file pontix.env   # one MCP server for every installed module
```

`inspect` prints JSON (the control panel reads it); `--summary` is the short
form for a person. It also reports, per module, `package` (`@pontix/adapter-<id>`),
`version` (from the package's own manifest) and `install`: `npm` for a copy a
package manager placed in `node_modules`, `checkout` for a directory of this
repository, including a `node_modules` symlink into one.

Point your MCP client at it, one entry for every module:

```json
{
  "mcpServers": {
    "pontix": {
      "command": "pontix",
      "args": ["serve", "--env-file", "/absolute/path/pontix.env"]
    }
  }
}
```

If your client cannot find `pontix` on its `PATH` (a client does not read your
shell's startup files), use the absolute path that `which pontix` prints.

Once it is wired, run `pontix check <module>` and then ask the client for
`pontix_status`, which says which modules came up and why one did not. With no
module able to start, `serve` stays up serving `pontix_status` alone and logs the
reason to stderr.

**Do not run it as `npx pontix`.** An MCP client starts the server from its own
directory, where `npx` cannot see this package, and `npx` then downloads
whatever is published under the unscoped name `pontix` — which is not this
project — and runs it with your credentials.

Credentials come from the environment or from the file you name with
`--env-file`; no file is read implicitly. Tools that write stay off unless you
pass `--allow-writes`. `pontix serve --http` serves over HTTP for clients that
are not a local child process. The other commands are `pontix check <module>`,
`pontix capture <module>` and `pontix accounts`; run `pontix --help` for every flag.

## Several accounts of one service

One module can serve several accounts, for example two Wallapop accounts or a
personal and a work calendar. Name each account with lowercase letters and
digits, starting with a letter (`personal`, `work`, `maria`).

- The **primary** account is configured exactly as before (stored and
  environment names unchanged). Its name is `principal` until you choose one:
  `pontix accounts primary <module> <name>` (`default`, its old name, is not
  accepted there). `--account default` still means the primary account, unless an
  account really called `default` exists. If a named account is already called
  `principal`, the unnamed primary stays `default` so no name appears twice. That only renames a label in
  `accounts.json` (override with `--accounts-file` or `PONTIX_ACCOUNTS_FILE`);
  no secret moves.
- Another account is stored with `--account <name>` and read from the
  environment as `FIELD__NAME` (`PONTIX_WALLAPOP_REFRESH_TOKEN__WORK`). Every
  declared field is per account, base URL and client id included.
- `pontix login`, `check` and `capture` take `--account <name>`. The report
  names the account unless it is the primary, whose output is unchanged.
- `pontix accounts list <module>` shows what `serve` would serve.
- Every tool gains an optional `account` argument; omitted means the primary.
- `--allow-writes=wallapop:work` lets only that account write;
  `--allow-writes=wallapop_send_message:work` limits one tool; without
  `:<account>` every account of the module may write.

```bash
pontix login wallapop --account work
pontix check wallapop --account work
pontix serve --allow-writes=wallapop:work
```

### Blocking and granting from `panel.json`

The control panel's file may hold a `permissions` key, which `pontix serve`
follows while it runs (with no module named on the command line):

```json
"permissions": {
  "wallapop": {
    "deny": [{ "access": "write", "account": "work" }, { "tool": "search_listings" }],
    "allowWrites": [{ "tool": "add_favorite", "account": "@primary" }]
  }
}
```

- `deny` rules block by `access` (`read`, `write`, `third_party`), by `tool` (the
  connector's own name, without the `wallapop_` prefix; a deny also takes the prefixed one) and by `account`; a rule
  with several fields needs all of them, and `{}` blocks the connector. A deny
  wins over everything, `--allow-writes` included.
- `allowWrites` opens one write tool for one account. It does not allow other
  people's data: that is still consent.
- `account` is a name, or `@primary` for the primary account whatever it is
  called. A deny naming the primary by its current name also blocks it (only
  `@primary` survives a rename); a grant never matches that way.
- A rule that cannot be understood blocks rather than allows, and is named in the
  log; that includes an unknown key such as `denny`, which blocks the connector. The one exception is a connector key that is not a valid connector id: it can match no connector, so it is only logged. If `panel.json` exists but cannot be read when the server starts, no
  connector tool is served until it can be; once running, an unreadable file
  changes nothing. No file, or no key, means no rules.

Details: [architecture](../../docs/architecture.md#permissions-permissions-in-paneljson).

## Sign in with a browser

```bash
pontix login <module> [--port <n>] [--account <name>] [--env-file <path>] [--secrets-file <path>]
```

For a connector whose sign-in cannot be done by pasting a token, such as
`wallapop`, `pontix login <module>` opens a browser window, lets you sign in to
the service as you normally would (SMS codes and captchas included), captures
the result and stores the **refresh token** in your credential store under the
connector's own field. The token is never printed. After that `pontix serve`
refreshes access tokens by itself; there is no browser at runtime.

It needs a credential store and a browser it can drive. The store is created by
the first login from a key kept **outside** `~/.config/pontix/`:

```bash
openssl rand -hex 32 > ~/.config/pontix.key && chmod 600 ~/.config/pontix.key
```

`pontix login`, `check` and `serve` find `~/.config/pontix.key` and
`~/.config/pontix/secrets.json` by themselves; elsewhere, name both with
`--secret-key-file` and `--secrets-file` (or `PONTIX_SECRET_KEY_FILE` and
`PONTIX_SECRETS_FILE`) on every command.

The browser logins (`mercadona` and `wallapop`) need `playwright-core` plus Google
Chrome; `telegram` signs in in the terminal, with no browser. Pontix does not install
either, because serving connectors must never carry a browser. Install
`playwright-core` where `pontix` can find it (`npm install -g playwright-core`),
or set `PONTIX_LOGIN_BROWSER` to the path of a Chromium or Chrome executable.
A connector that declares no OAuth sign-in says so and exits. One whose OAuth
declaration has no redirect of its own (`gcal`) signs in through a one-shot
listener on `127.0.0.1`: the authorization address is printed, and `--port <n>`
fixes the port for a client that registered an exact redirect URI.

A connector that signs in on its own website (`mercadona`) uses the same
browser: it opens the site, you sign in there yourself (reCAPTCHA included),
and Pontix stores the one response field the connector declares, then closes
the window. It reads no cookie or local storage and never prints the value.

## More

- [Project README](https://github.com/getpontix/pontix#readme)
- [Connector inventory](https://github.com/getpontix/pontix/blob/main/docs/connectors.md)
- [Writing an adapter](https://github.com/getpontix/pontix/blob/main/docs/adapter-guide.md)

## Licence

AGPL-3.0-only. Free software: you can use, study, change and share it under the
terms of the GNU Affero General Public License, version 3.
