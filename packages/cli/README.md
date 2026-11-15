# @pontix/cli

The `pontix` command. [Pontix](https://github.com/angeltonio/pontix) is a
community catalog of MCP connectors for your own accounts, mostly on services
that never shipped an official API. You bring your own credentials, the
connectors run on your machine, and your assistant gets tools such as
`playtomic_list_upcoming_matches`.

This package is the command that serves them. Install it next to the connectors
you want.

## Install

```bash
npm install -g @pontix/cli @pontix/adapter-gcal @pontix/adapter-playtomic
```

Node 20.12 or newer. Each connector is its own package, named
`@pontix/adapter-<service>`. Install connectors the same way as the CLI —
globally beside it — because `pontix` finds them next to itself, not in the
directory it is started from.

## Use

```bash
pontix inspect                       # what is installed, and what each module needs
pontix serve --env-file pontix.env   # one MCP server for every installed module
```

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

If your client cannot find `pontix` on its `PATH`, use the absolute path that
`which pontix` prints.

**Do not run it as `npx pontix`.** An MCP client starts the server from its own
directory, where `npx` cannot see this package, and `npx` then downloads
whatever is published under the unscoped name `pontix` — which is not this
project — and runs it with your credentials.

Credentials come from the environment or from the file you name with
`--env-file`; no file is read implicitly. Tools that write stay off unless you
pass `--allow-writes`. `pontix serve --http` serves over HTTP for clients that
are not a local child process. The other commands are `pontix check <module>`
and `pontix capture <module>`; run `pontix --help` for every flag.

## More

- [Project README](https://github.com/angeltonio/pontix#readme)
- [Connector inventory](https://github.com/angeltonio/pontix/blob/main/docs/connectors.md)
- [Writing an adapter](https://github.com/angeltonio/pontix/blob/main/docs/adapter-guide.md)

## Licence

AGPL-3.0-only. Free software: you can use, study, change and share it under the
terms of the GNU Affero General Public License, version 3.
