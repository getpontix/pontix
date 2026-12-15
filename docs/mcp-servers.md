# External MCP servers

Pontix can pass through the tools of an MCP server someone else wrote, such as Dokploy's official server. You add the server in the panel, pick which of its tools to expose, and your AI client reaches them through the same Pontix endpoint as your connectors, named `<serverId>_<tool>`.

Connectors and MCP servers are different things, and the panel keeps them apart:

| | Connector | MCP server |
| --- | --- | --- |
| Written by | Pontix, against its adapter contract | A third party |
| Installed from | npm, with Sigstore provenance checked | npm, at a version and hash you pin |
| Tools | A fixed, reviewed set | Whatever the server offers; you choose |
| Panel section | Connectors | MCP servers |

Design and decisions: [#176](https://github.com/getpontix/pontix/issues/176).

## What protects you, and what does not

Read this before adding a server: **an MCP server is third-party code running on your machine.**

What Pontix does:

- **It pins the version and the hash.** The server is installed at the exact version you set, with `npm --ignore-scripts`, so no install scripts run. Its sha512 integrity is checked on every install, and nothing is ever updated behind your back.
- **It gives the server a minimal environment.** The child process gets only the variables you declared, plus `PATH`, `NODE_ENV` and its own `HOME`. It never sees `PONTIX_SECRET_KEY`, your connector credentials, or another server's secrets.
- **Tools that can write are off until you confirm them.** Only tools that declare themselves read-only (`readOnlyHint: true`) start on. You confirm each write tool yourself, and Pontix records what you saw: the tool's title, description, input schema and annotations. If the server later changes any of that, the tool turns off until you confirm it again.
- **It keeps a record.** Every call is written to `audit.jsonl`, next to the status file, as metadata only: the server, the tool, the outcome and the duration. Never the arguments or the results.
- **It caps the damage.** Results are cut at 256 KiB, calls time out after 30 s, and each server is limited to 60 calls a minute. All three can be changed per server.

What it does **not** do:

- **It is not a sandbox.** The server runs as the same user as Pontix. A hostile package can read what Pontix can read, including its data directory, and can use the network. Process separation keeps secrets out of the server's environment; it does not stop a malicious server.
- **A read-only label is the server's own claim.** A dishonest server can mark a write tool read-only. The label only decides what starts on. Your choice decides what is exposed, and the pinned version and hash are what keep that choice valid.
- **Tool descriptions reach your AI.** They are an injection surface, which is why the panel shows them in full and why a changed description needs a new confirmation.

**Add only servers you would trust with this machine.** Official servers from the vendor of the system they control are the intended case.

## Adding a server

The panel keeps a short catalog of servers it knows. Picking an entry means you never type a package, a version or a variable name: you only give what is yours.

1. Open **MCP servers** in the panel and choose **Add MCP server**.
2. Pick an entry: **Dokploy**, **Sentry** or **Brave Search**. The chooser shows what each one does and links to its source.
3. Fill in the form. The name is suggested; the other fields are the ones that are yours, such as a URL and an API key. A key is stored encrypted and never comes back to the browser; `panel.json` holds only a reference to it.
4. Tick the acknowledgement that this runs third-party code, and save. A new server starts switched off.
5. Choose **Test connection**. Pontix installs the package, starts it, lists its tools and stops it. The first install can take a minute. The catalog already pins the integrity, so there is nothing to pin.
6. In the tool list, keep the read-only tools you want and turn on any write tool you need. Each write tool asks for confirmation. Then save.
7. Switch the server on. `pontix serve` picks the change up without a restart, and connected clients see the new tools.

### Custom server (advanced)

For a server that is not in the catalog, choose **Custom (advanced)** in the chooser. You give the **name** (lowercase letters, digits and dashes; it becomes the tool prefix and must not match a connector id or `pontix`), the **npm package** and its **exact version** (`1.2.3`, never a range or a tag), and the **settings** (environment variables), each a plain value or a secret. The MCP program runs on this machine; a service hosted elsewhere is reached at the URL you put in the settings. After the first **Test connection**, choose **Pin this integrity**, then continue from step 6 above.

### How catalog entries are pinned

Each entry pins an exact version and its sha512 integrity, in `packages/panel/src/web/mcp-catalog.ts`. Pontix never moves them on its own. A maintainer bumps both after reviewing the release, getting the integrity with:

```sh
npm view @dokploy/mcp@<version> dist.integrity
```

A test checks that every entry is well formed: a valid name, an exact version, a `sha512-` integrity, unique variable names and labels in both languages.

Running the panel behind a reverse proxy? The proxy must pass the original `Host` header through, or the panel refuses changes to MCP servers. Traefik and Caddy do this by default; nginx needs `proxy_set_header Host $host;`.

## Walkthrough: Dokploy

[Dokploy](https://dokploy.com) publishes an official MCP server, `@dokploy/mcp` ([source](https://github.com/Dokploy/mcp)). These facts come from reading version 0.30.7 of the package:

- It reads `DOKPLOY_URL` and `DOKPLOY_API_KEY`.
- It offers **604 tools** across Dokploy's whole API. 226 of them declare `readOnlyHint: true`, and 52 declare `destructiveHint: true`.
- `DOKPLOY_TOOL_PRESET` narrows the list before Pontix ever sees it:

| Preset | Tags | Tools | Read-only |
| --- | --- | --- | --- |
| `minimal` | project, application | 43 | 11 |
| `core` | project, server, application | 62 | 24 |
| `deploy` | project, environment, server, application, compose, domain, deployment | 119 | 47 |
| `all` (default) | everything | 604 | 226 |

`DOKPLOY_ENABLED_TAGS` and `DOKPLOY_DISABLED_TAGS` (comma-separated) give finer control.

### 1. Create an API key in Dokploy

In Dokploy, go to **Settings → Profile → API/CLI** and generate a key. A key carries its user's permissions, so a user with access to only the projects you want Pontix to manage limits the blast radius further.

### 2. Add the server in the Pontix panel

Choose **Add MCP server**, then **Dokploy**, and fill in:

| Field | Value |
| --- | --- |
| Your Dokploy URL | For example `https://dokploy.example.lan` |
| API key | The key from step 1 |
| Which tools to offer | "Deploying apps", already selected. The dropdown lists every preset in the table above |

The name is `dokploy`, and the package, version `0.30.7` and integrity come with the catalog entry. Tick the acknowledgement and save.

The URL may point to a private network or to another server. The MCP program is the one that connects to it, so the Pontix container must be able to reach that address.

### 3. Test, pin, choose tools

Test the connection and review the tools. The integrity is already pinned by the catalog. With the `deploy` preset, the 47 read-only tools start on. They include listing projects (`project-all`), reading an application (`application-one`), its logs (`application-readLogs`) and its deployments (`deployment-all`, `deployment-readLogs`).

Turn on write tools one by one, only the ones you want your AI to run. A reasonable first set is:

- `application-redeploy` and `compose-redeploy`: redeploy what is already configured.
- `application-start` and `application-stop`, if you want start and stop as well.

Leave tools such as `application-delete`, `compose-delete`, `project-remove` and `application-saveEnvironment` off unless you have a specific reason to turn them on.

### 4. Switch it on

Switch `dokploy` on. Your AI client now sees tools such as `dokploy_project-all` and `dokploy_application-redeploy`. Every call shows up under **Activity** marked `MCP server: dokploy`, and in `audit.jsonl`.

### Updating Dokploy's server

Pontix never updates the package. To move to a new version, edit the server, change the version, test again, pin the new integrity, and review the tool list: write tools whose definition changed come back switched off until you confirm them again.

## Sentry

[Sentry](https://sentry.io) publishes an official MCP server, `@sentry/mcp-server` ([source](https://github.com/getsentry/toolkit)). These facts come from starting version 4.8.0 and listing its tools:

| Field | Value |
| --- | --- |
| Auth token | A personal token from your Sentry account settings. Read permissions are enough for the read-only tools |
| Your Sentry URL | Only for a self-hosted Sentry. Empty means sentry.io |
| Which tools to offer | "Looking into problems", already selected |
| Usage data | "Do not send", already selected. The program sends its own telemetry to Sentry unless told not to |

| Tool set | `MCP_SKILLS` | Tools | Read-only |
| --- | --- | --- | --- |
| Looking into problems | `inspect` | 54 | 52 |
| Also updating issues | `inspect,triage` | 58 | 52 |
| Everything | all six skills | 79 | 53 |

Even the smallest set is about 220 KB of tool definitions, which your AI client may load into its context. After the test, turn off what you do not use. `search_issues`, `get_issue_details`, `search_errors` and `find_projects` are a good start.

It needs Node 22.15 or later. The Docker image has it; if you run the CLI on an older Node, the connection test fails.

## Brave Search

[Brave Search](https://brave.com/search/api/) publishes an official MCP server, `@brave/brave-search-mcp-server` ([source](https://github.com/brave/brave-search-mcp-server)). Version 2.2.0 offers 9 tools, all of them declared read-only.

Create an API key in the [dashboard](https://api-dashboard.search.brave.com/app/keys) and paste it in the form. Every search your AI makes counts against your Brave plan. The summarizer and answers tools need a plan that includes them.

The form starts with web search, news search and LLM context. `brave_place_search` is only in the full set because its definition alone is 86 KB.

## Where things live

| What | Where |
| --- | --- |
| Server config (no secrets) | `panel.json`, key `mcpServers` |
| Secrets | The encrypted credential store, module `mcp.<serverId>` |
| Installed packages | `<PONTIX_DATA_DIR>/mcp-servers/<serverId>/<version>/` |
| Which tools were read-only | `<PONTIX_DATA_DIR>/mcp-servers/<serverId>/state.json` |
| Call record | `audit.jsonl`, next to the status file, rotated at 10 MB, 3 files kept |

Removing a server deletes its config and its secrets. Its install directory is left in place, because a running `pontix serve` may still be using it; you can delete it by hand once the server is gone.

## Not supported yet

- **Remote (HTTP) MCP servers.** Only local servers installed from npm run today.
- **OAuth to a remote server.**
- **Resources, prompts and sampling.** Pontix passes through tools only.
