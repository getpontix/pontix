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

Read this before adding a server: **an MCP server you install is third-party code running on your machine.** (A remote server runs no code here, but it is sent your AI's calls: see [Remote server (HTTP)](#remote-server-http).)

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

1. Open **MCP servers** in the panel. The page lists what is **Installed**, and below it the catalog, always visible and grouped by category: a search box above it finds an entry by name, description, id or package, and the chips show one category at a time.
2. Choose an entry, such as **Dokploy**, **Sentry** or **Brave Search**. The catalog shows what each one does and links to its source; an entry you already added is marked **Added**, and you can still choose it again for a second instance, such as another Dokploy host.
3. Fill in the form. The name is suggested; the other fields are the ones that are yours, such as a URL and an API key. A key is stored encrypted and never comes back to the browser; `panel.json` holds only a reference to it.
4. Tick the acknowledgement that this runs third-party code, and save. A new server starts switched off.
5. Choose **Test connection**. Pontix installs the package, starts it, lists its tools and stops it. The first install can take a minute. The catalog already pins the integrity, so there is nothing to pin.
6. In the tool list, keep the read-only tools you want and turn on any write tool you need. Each write tool asks for confirmation. Then save.
7. Switch the server on. `pontix serve` picks the change up without a restart, and connected clients see the new tools.

**GitHub** is a remote entry: GitHub hosts the server at `https://api.githubcopilot.com/mcp/`, so nothing is installed here and you tick the acknowledgement that your AI's calls are sent to GitHub. You only give a personal access token (a classic one with the `repo`, `read:org` and `read:user` scopes, or a fine-grained one with read access to the repositories you choose; an organization may need to approve it). The entry limits the server to the `repos`, `issues`, `pull_requests` and `users` toolsets to keep the tool list short; you can change that afterwards with **Edit**, in the `X-MCP-Toolsets` header.

**Notion** is a remote entry that signs in with OAuth instead of a token: Notion hosts the server at `https://mcp.notion.com/mcp` ([source](https://developers.notion.com/docs/mcp)), nothing is installed here, and the form asks for nothing secret. To add it:

1. Choose **Notion** in the catalog, tick the acknowledgement that your AI's calls are sent to Notion, and save. The server starts switched off and its card reads **Sign-in required**.
2. Choose **Sign in** on the card. This tab goes to Notion's own page: approve there, and Notion sends you back to the panel, which saves the sign-in. The card then reads **Signed in**.
3. Choose **Test connection**, pick the tools as for any server, and switch it on.

Pontix registers itself with Notion the first time, so there is no client ID to create.

**Hostinger** has three entries, **Hostinger DNS**, **Hostinger Domains** and **Hostinger VPS**, so your AI only sees the part of your account you pick. All three run `@hostinger/mcp` ([source](https://github.com/hostinger/mcp)); the catalog names which of the package's executables to run (the entry's `bin`). **Todoist** runs `@todoist/mcp` ([source](https://github.com/todoist/todoist-mcp)). Each is a stdio server, installed and pinned like Dokploy; see [Walkthrough: Hostinger and Todoist](#walkthrough-hostinger-and-todoist).

### Custom server (advanced)

For a server that is not in the catalog, choose **Custom (advanced)** at the end of the catalog. For a server the vendor hosts at a URL, see [Remote server (HTTP)](#remote-server-http) below. For a package, you give the **name** (lowercase letters, digits and dashes; it becomes the tool prefix and must not match a connector id or `pontix`), the **npm package** and its **exact version** (`1.2.3`, never a range or a tag), and the **settings** (environment variables), each a plain value or a secret. The MCP program runs on this machine; a service hosted elsewhere is reached at the URL you put in the settings. After the first **Test connection**, choose **Pin this integrity**, then continue from step 6 above.

### How catalog entries are pinned

Each entry pins an exact version and its sha512 integrity, in `packages/panel/src/web/mcp-catalog.ts`. Pontix never moves them on its own. A maintainer bumps both after reviewing the release, getting the integrity with:

```sh
npm view @dokploy/mcp@<version> dist.integrity
```

A test checks that every entry is well formed: a valid name, an exact version, a `sha512-` integrity, a valid `bin` when it names one, unique variable names and labels in both languages.

When a package ships several executables, the entry names the one to run with `bin`, which is saved as the server's `bin`, the same field the custom form's **Program to run** accepts. An entry without `bin` runs the package's only executable.

If a package declares an `engines.node` that the Node running Pontix does not satisfy, **Test connection** shows a notice and the log records the same warning each time the server starts. It never blocks: a package may declare more than it needs. A range Pontix cannot read gives no notice.

Running the panel behind a reverse proxy? The proxy must pass the original `Host` header through, or the panel refuses changes to MCP servers. Traefik and Caddy do this by default; nginx needs `proxy_set_header Host $host;`.

## Remote server (HTTP)

Some vendors host their own MCP server and no longer publish one to npm. For those, choose **Custom (advanced)** and set **Where the MCP program runs** to *The service hosts its own MCP server at a URL*. Nothing is installed: Pontix connects to the address you give it, lists its tools and passes them on, with the same read-only default, write confirmation, limits and audit record as any other server.

**The address.** It is the MCP URL the vendor publishes, such as `https://mcp.example.com/mcp`.

- It must be `https://`. `http://` is accepted only for this machine (`localhost`, `127.x.x.x`, `[::1]`).
- It cannot carry a query string (`?...`) or a fragment (`#...`), or a user name and password. A token in the address would end up in the saved settings and in logs, so tokens go in headers.
- A redirect is refused, never followed: following it would hand your headers to another site. When a server redirects, **Test connection** fails and the message names the origin it pointed at. Edit the server and put the address it really lives at.

**Headers.** Each header is sent with every request. A header is a **plain value** (stored in `panel.json`) or a **secret** (stored encrypted, never shown again; an existing one shows `set`, with Replace and Remove). A secret can have a **prefix**, text put before the value: for `Authorization` it is usually `Bearer ` (with the trailing space), so you type only the token.

- A secret is stored as `mcp.<server>.<header>` with each `-` in the header's name read as `_`, so `X-Api-Key` is stored as `X_Api_Key`. Two headers that would share one stored name (`X-Api-Key` and `X_Api_Key`) are refused. After that mapping the name must start with a letter and use only letters, digits and underscores (64 at most). A plain value has no such limit.
- Pontix sets some headers itself, and refuses them as yours: `Host`, `Content-Length`, `Content-Type`, `Accept`, `Connection`, `Transfer-Encoding`, `Mcp-Session-Id`, `Mcp-Protocol-Version` and `Last-Event-Id`.
- Pontix scrubs a secret's value from its own errors and logs, both alone and with its prefix.

**OAuth.** Some hosted servers take a sign-in instead of a token in a header. In the custom form, set **Authentication** to *Sign in with OAuth*; an `http` server in `panel.json` then carries an `oauth` object. The form has three optional fields: **Scope**, **Client ID** (leave it empty to let Pontix register itself with the service) and **Client secret** (stored encrypted; an existing one shows `set`, with Replace and Remove). Headers stay available next to OAuth, except `Authorization`, which the form refuses. Editing a server and switching back to *Headers* removes its sign-in. The panel signs in (below) and `pontix serve` keeps the sign-in alive:

- It connects with the stored access token and, when the server stops accepting it, refreshes it with the stored refresh token and keeps the new tokens. Only `pontix serve` refreshes (some services revoke the whole sign-in if an old refresh token is used twice), one request at a time per server.
- With no stored sign-in, or when the service revokes it (`invalid_grant`, or a 401 right after a refresh), the server shows **Sign-in required** (`sign_in_required`) and its tools are unavailable. It is not retried by itself; it starts as soon as a sign-in is saved. A refresh that fails because the service or the network is down is retried like any other failure, and keeps the sign-in.
- `pontix serve` never opens a browser, registers a client or asks for a sign-in on its own, and writes only the `oauth_tokens` secret. Signing in is the panel's job.
- Your own `headers` go to the server's address only, never to the service's sign-in or token endpoints, and redirects are refused everywhere.

- `scope` (optional): space-separated scope tokens, printable characters with no quotes or backslashes.
- `clientId` (optional): a client id you registered with the service, for a service that does not register clients by itself.
- `clientSecret` (optional): `{ "secret": "mcp.<server>.oauth_client_secret" }`, the secret of that client.
- Unknown keys inside `oauth` are refused, and so is an `Authorization` header on the same server: the token comes from the sign-in.
- The names `oauth_tokens`, `oauth_client` and `oauth_client_secret` are reserved for the sign-in and cannot be a header secret. Removing the server forgets them with the rest of its secrets.

**Signing in from the panel.** A server that signs in with OAuth shows **Sign-in required** (with an amber light) and a **Sign in** button until it has a sign-in, and again when the service revokes it or it expires and cannot be refreshed. To reconnect, choose **Sign in** (or, from **Signed in**, the quiet **Sign in again**): this tab goes to the service, you approve, and you come back to the panel. The button can answer with a short message instead of leaving the page: *This service does not let Pontix register itself* (`oauth_client_needed`: add a client ID in **Edit**), *Pontix could not find how to sign in to this service* (`oauth_discovery_failed`: check the address), or that Pontix does not know the address it is reached at (`address_unknown`: see below). **Test connection** on a server without a sign-in says *Sign in to this service first*. Behind it, `POST /api/mcp-servers/<id>/oauth/start` (signed in to the panel, with the CSRF header) answers `{ "authorizationUrl": "..." }`; you open it, approve on the service's own page, and the service sends your browser back to the panel, which saves the sign-in. The runtime picks it up within a couple of seconds.

- **Where the service sends you back.** To the panel's `/oauth/callback`: `PONTIX_PANEL_PUBLIC_URL` plus that path when it is set, else the panel's own loopback address. When the panel sits behind a proxy or on another machine, set `PONTIX_PANEL_PUBLIC_URL` to the address your browser uses for it, or the service will send you somewhere the panel cannot answer. The browser does the redirect, so a private address works.
- **How Pontix finds the service.** It reads the server's protected resource metadata (RFC 9728) and then the authorization server's metadata, and asks for a token for that resource (RFC 8707) with PKCE (S256). If the answer names its issuer (RFC 9207), it must be the one the sign-in started with.
- **Which client it uses.** With a `clientId` in `oauth`, that one (and its secret). Otherwise Pontix registers itself with the service (dynamic client registration, RFC 7591, as the public client "Pontix") the first time and reuses that client for the same service and redirect address. A service with no registration, or that refuses it, answers `oauth_client_needed`: register a client with the service for your redirect address and give Pontix its id (and secret) in `oauth`.
- **What is stored**, all in the encrypted store under `mcp.<server>`: `oauth_tokens` (the access token, the refresh token, when it was obtained and from which issuer), `oauth_client` (the registered client and its issuer; only when Pontix registered it) and, if you gave one, `oauth_client_secret`. They are written once, when the sign-in completes, in one step. Changing the server's address or its `clientId` forgets `oauth_tokens` and `oauth_client` (they belong to another service or client); setting `oauth` to `null` forgets all three.
- **What a failed sign-in does.** A denied or expired sign-in, a wrong or reused `state`, an answer from another issuer, or a code the service refuses leaves the store untouched and shows a short page; nothing the service sent is shown or logged. A pending sign-in lasts ten minutes and is used once.
- **Test connection** reads the stored sign-in but never refreshes it (only `pontix serve` does): an expired one reports `sign_in_required`.

**What leaves your machine.** Pontix sends the service your AI's calls to its tools, with their arguments, along with your headers, and passes the service's tool descriptions and results back to your AI. Everything your AI puts into a call reaches that vendor. No code from the service runs on your machine, so the integrity pin does not apply: a remote server has nothing to pin, and the test shows no integrity row. The acknowledgement in the form is about this data, and it is asked again when you change the address. Tool descriptions are still an injection surface, so write tools stay off until you confirm them.

Add only services you would trust with the data your AI works with. Changing the address clears the last test, so test again before choosing tools.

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

On the **MCP servers** page, choose **Dokploy** in the catalog and fill in:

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

## Walkthrough: Hostinger and Todoist

### Hostinger

Hostinger publishes `@hostinger/mcp` ([source](https://github.com/hostinger/mcp)), version 12.4.2, MIT. It ships one executable per service. The catalog has three entries, and each runs one of them:

| Entry | Executable | Operations it covers |
| --- | --- | --- |
| Hostinger DNS | `hostinger-dns-mcp` | 11: DNS records and snapshots |
| Hostinger Domains | `hostinger-domains-mcp` | 48: portfolio, availability, WHOIS contacts, forwarding, transfers |
| Hostinger VPS | `hostinger-vps-mcp` | 69: virtual machines, backups, snapshots, firewalls, SSH keys, Docker |

Every executable offers the same seven tools: `search`, `execute-read` and `multi-execute-read` (read-only), and `execute-write`, `multi-execute-write`, `execute-destructive` and `multi-execute-destructive`. The operations are inside those tools, so Pontix's switch works on the seven tools, not on each operation. Only the three read-only tools start on. `execute-read` refuses any operation that is not a read, in the package's own code: that is the package's enforcement. Pontix's own gating is by `readOnlyHint`, and the write and destructive tools stay off until you confirm each one.

The settings are one secret, `HOSTINGER_API_TOKEN`, and it is required. Create it in hPanel, in your profile's API section. **A Hostinger token has no scopes**: it can do everything your account can, so what your AI can do is limited only by the tools you switch on. Without a token the package would open an OAuth flow in a browser, which cannot work here, so the entry insists on the token. The older `API_TOKEN` and `APITOKEN` names are deprecated and are not offered.

What leaves the machine: your AI's calls go to `developers.hostinger.com`, with your token. Nothing else was found sending data. Adding more than one Hostinger entry stores the token once per entry.

### Todoist

Todoist publishes `@todoist/mcp` ([source](https://github.com/todoist/todoist-mcp)), version 26.1.0, MIT. The entry runs `todoist-mcp`, the stdio executable, not `todoist-mcp-http`. The one setting is the secret `TODOIST_API_KEY`: in Todoist, go to **Settings → Integrations → Developer** and copy your API token. It acts as you, with access to everything in your account.

- **Node.** The package declares Node `>=24`, and the Docker image runs Node 24, so no Node notice appears. If you run the CLI on an older Node, **Test connection** shows one.
- **Size.** It offers **55 tools**, 25 of them read-only, and the list is about 193 KB, which is a lot for your AI to carry in every conversation. Only the 25 read-only tools start on. Narrowing the list is tracked in [#204](https://github.com/getpontix/pontix/issues/204).
- **What leaves the machine:** your AI's calls go to Todoist's API (`api.todoist.com`), with your token. Nothing else was found sending data.
- **Write tools.** Creating, completing, moving and deleting tasks and projects are write tools. They stay off until you confirm each one.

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

- **Resources, prompts and sampling.** Pontix passes through tools only.
