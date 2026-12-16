# Architecture

## The problem this shape solves

Connectors to undocumented services break. Not occasionally — routinely, on
someone else's deploy schedule. Most of what this project connects to is that
kind of service, and the shape below is built for it; a documented API such as
Google Calendar's fits the same shape and breaks less. Any design that couples "how we reach the
service" to "how we speak MCP" turns each of those breakages into a change in
shared code, and in a community project that is how the whole thing dies.

So the two concerns are separated at the package boundary.

## Layers

### `@pontix/core` — the contract

Defines `Adapter`, `ToolDefinition`, `AdapterSession`, plus the shared
machinery every connector must use: `HttpClient`, `RateLimiter`, `TtlCache`,
credential resolution, the authentication lifecycle, and the error taxonomy.

Core has no MCP dependency. It could back a CLI or an HTTP service tomorrow.

#### Staying authenticated

The *lifecycle* of a session is the same for every service, so `AuthSession`
owns it. The *flow* differs for all of them, so the adapter owns that by
implementing `AuthFlow`: `login`, an optional cheaper `renew`, and `authorize`
to say how the token reaches the wire.

Two lifecycles exist among the services this project targets, and both are
supported:

- **Published expiry and a refresh endpoint.** Renewal happens *before* a
  request would fail. Renewal being rejected is ordinary — services rotate and
  expire refresh tokens — so it falls back to a full login rather than erroring.
  `adapters/wallapop` is the worked example.
- **No expiry, no refresh.** The only signal is a rejected request, so
  `HttpClient` recovers once on a 401/403 and retries with the new token.
  `adapters/mercadona` is the worked example.

`adapters/gcal` sits between the two. Google publishes the expiry, but there is
no `renew`: the refresh token never changes, and the one `login` request that
exchanges it is also how every new access token arrives. The refresh token itself
is obtained out of band, so the "needs a browser" case below is handled by the
operator doing it once, not by Pontix.

Three properties are not negotiable, because each one is a failure we can
predict:

| Property | The failure it prevents |
| --- | --- |
| Single flight | A model fires tool calls in parallel; ten dead tokens must cause one re-authentication, not ten |
| Separate retry budgets | A 503 storm consuming the one attempt an expired token is owed |
| A terminal `auth_required` state | Hammering someone else's login endpoint forever with a password that is simply wrong |

That last one is why `auth_required` and `auth_failed` are distinct codes.
`auth_failed` means the upstream rejected a token and recovery is worth trying.
`auth_required` means only the operator can fix it — wrong credentials, a locked
account, or a flow that needs a browser — and the session stops trying until
the server is restarted.

Flows that cannot recover without a human (OAuth authorization codes, for
instance) are **not supported yet**: an adapter needing one has nothing to
declare as `login`. The terminal state above is already the right answer for
them, so adding them later means adding an interactive path, not reshaping the
contract.

### `@pontix/mcp-runtime` — the protocol

Consumes any number of `Adapter`s and produces one running MCP server, so a
client needs a single entry however many connectors are installed. It owns:

- tool naming (`<adapterId>.<toolName>`)
- input validation from the adapter's Zod schemas
- response caching when `cacheTtlMs` is declared
- the write gate (`readOnly: false` tools are skipped unless `allowWrites`,
  which is `true` for every write tool or a list of module ids and tool names;
  `gcal_create_event` was the first tool behind it)
- error mapping, so raw upstream payloads and credentials never reach the model
- per-module startup boundaries, and the `pontix_status` tool that reports them

Most of that list, from validation to error mapping, is the tool engine's, which
lives inside this package (next section). What is left for MCP is registering
tools on a server and shaping answers for a client.

Adapter authors never edit this package.

External MCP servers (`mcpServers` in `panel.json`) go through a write gate of
their own. A tool the upstream marks `readOnlyHint: true` is served unless the
owner switched it off. Any other tool is served only when the owner switched it
on **and** confirmed it as a write: the confirmation records a fingerprint of
the tool's title, input schema, annotations and description, and counts only while the
tool as listed now still matches it. Global `allowWrites` still opens such a
tool without a confirmation, as it does for connectors. A tool whose
confirmation stopped matching (or that stopped being read-only) is withdrawn and
reported as `needsConsent` in `pontix_status` (the names last seen read-only are kept per server in `state.json` under its install directory, so a hint lost while Pontix was down is still noticed), and the call is refused rather
than forwarded; the runtime never edits `panel.json`, the panel asks again.

#### The tool engine

Running a tool is one job and speaking MCP is another, so they are separate
inside this package. The engine (`packages/mcp-runtime/src/engine/`) takes the
tools of a module and runs a call. It owns:

- which tools are served at all, and the one permission policy that decides it:
  the operator's deny rules, the write gate (per account), and the
  third-party-data consent (see "Permissions" below)
- validating input against the tool's schema, and the optional `account`
  argument that routes a call
- which account answers, the per-account cache, the session lease and its
  return, timing, and the record of what happened (status file and audit log)
- turning every failure into one result: a code, a retry hint when there is one,
  and the text that is safe to show. An error that is not a `PontixError` is
  reduced to a generic text and its own message never leaves the engine

An **access adapter** owns the opposite half: how a request arrives and how an
answer looks. The MCP one (`tools.ts`) asks the engine for the tools, registers
each on an `McpServer` with the engine's name, description and schema, and turns
a result into a `CallToolResult`. It keeps no routing, permission, cache or
event logic. **MCP and REST are the access paths today**; the
[roadmap](roadmap.md) says what is planned.

For a path that is not MCP the engine has a **catalogue**:
`StartedModules.catalogue()` (also on what `serveHttp`, `buildServer` and
`serveAdapters` return) lists the tools served right now, connectors and external
MCP servers alike, as one protocol-free entry each: name, source (`connector` or
`mcp-server`), module and tool name, description, `readOnly`, `thirdPartyData`,
the accounts a call can name, the input as JSON Schema, and `invoke(raw, caller?)`
returning the engine's `ToolResult`. It is built on every call and never kept, so
a change of switches, consent, rules or modules shows in the next one. A connector
entry runs through the engine with the live rules; an external one runs through
the hub, which decides again at the call (selection, the owner's confirmation, the
rate limit, the result cap). `pontix_status` is MCP-only and is not listed. A
failure carries a machine-readable `reason` when the operator's rules refused it
(`blocked`, `writes`, `third_party_data`, and for an external write tool
`needs_consent`) or the account or tool is unknown (`unknown_account`,
`unknown_tool`); the codes and texts are unchanged, and a failure with no reason is
the tool's own. `invoke` takes an optional caller (`via`: `mcp`, `rest` or `cli`,
and a token id), which is written to the activity events and the audit lines as
`via` and `tokenId`; an absent `via` means MCP, so MCP records are what they always
were. Arguments and results are never recorded.

**REST** (`src/rest/`, described for users in [rest-api](rest-api.md)) is the
second access adapter, on the hub's port under `/api/v1`. It lists and calls the
catalogue, turns a result's code and reason into a status from one table
(`rest/status.ts`), and generates OpenAPI from the entries. It has its own
checks (Host, Origin, body, content type) and its own tokens, and shares only the
engine with MCP. The panel makes, lists and revokes the tokens through the same
`ApiTokenStore` (`panel/src/api-tokens-api.ts`), waiting only briefly for the file
lock so it never freezes.

Its tokens (`@pontix/core`, `api-tokens.json` beside `panel.json`) are stored as
SHA-256 hashes with a scope, and the scope reaches the engine as a **restriction**
on the caller. The engine applies it with the account resolved and before a
session is taken, in the same place for a connector and for the external hub; it
can only say no, so the operator's rules decide first and are not weakened. The
restriction is never recorded. For an account limit the engine decides from the
name alone, so an account outside the limit, one that does not exist and the
primary left out answer the same, and the listing a token gets (and the
`account` text in its schemas) names only the accounts it may use. A REST call
may wait for a module's request limit for about 10 seconds: the limiter takes the
bound from the async context (`withRateLimitBudget`) and refuses before taking a
slot, so no adapter has to know. Files a call stores are noted as they are saved
and come back beside `data` (`files`), never inside it, so what a connector
returns is the same on every path; the file also records the tool that saved it,
which is what lets a token limited by tool be given its files and no others.

Decisions behind the shape:

- **Inside `mcp-runtime`, not its own package.** A new package needs its own npm
  trust setup, and nothing outside the runtime uses the engine yet. A test
  (`engine/layout.test.ts`) walks every import reachable from the engine and
  fails on the MCP SDK or on any file outside the directory, so lifting it out
  later is a move, not an untangling.
- **One permission policy for every access path.** The rules are written once
  (`engine/permissions.ts`) and read twice: when the tools are listed and again
  at every call. Reading them at call time means a consent or grant withdrawn
  after a client listed the tools still refuses the call. A script or a command
  line gets no weaker gate than an MCP client: an agent with a shell could
  simply use that path, so a gate that only MCP respects would not be a gate.
- **Validate once.** `invoke` validates raw input and then runs. The MCP SDK has
  to parse before it calls a handler, using the engine's own schema, so that
  path enters through `invokeParsed`, which does not parse. Parsing twice would
  apply a schema's defaults and transforms twice. `invokeParsed` is for a host
  that has already parsed with exactly that schema, and for no other input.

#### Permissions (`permissions` in `panel.json`)

The operator can block a connector, a tool or an access class, and can open one
write tool for one account, without a restart. The file holds, per connector:

```json
"permissions": {
  "wallapop": {
    "deny": [{ "access": "write", "account": "work" }, { "tool": "search_listings" }],
    "allowWrites": [{ "tool": "add_favorite", "account": "@primary", "confirmedAt": "2026-12-16T10:00:00.000Z" }]
  }
}
```

- A `deny` rule has up to three fields, all optional, all of which must match:
  `access` (`read`, `write` or `third_party`; a tool is read or write by
  `readOnly`, and is also `third_party` when it declares `thirdPartyData`),
  `tool` (the adapter's own name; a deny also takes the prefixed one) and `account`. `{}` denies the connector.
- An `allowWrites` entry needs a `tool` and an `account`. It opens the write gate
  for that tool on that account and nothing else: third-party consent is still
  asked.
- **Precedence**: a deny first, then writes (the `--allow-writes` flag or a panel
  grant), then third-party consent. A deny wins over every grant, the flag
  included. No `permissions` key means exactly what it meant before it existed.
- **Accounts are slots.** `account` is a name, or `@primary` for the primary
  account (not a valid account name, so no account collides with it). A rule for
  `work` is about the non-primary account called `work`; it is never the primary
  that happens to be called `work` after a rename, and `default` is an ordinary
  name here. Renaming the primary neither loses a rule nor moves it. One
  exception, for `deny` rules only: a deny that names the primary by its current
  name (or by `default`, where that alias means the primary) also matches the
  primary, because wider is the safe side for a block; only `@primary` survives a
  rename, and `allowWrites` entries always keep the strict slot match.
- **Fails closed.** A grant that does not parse (including one with a key other
  than `tool`, `account` and `confirmedAt`) grants nothing. A `deny` that
  does not parse, a connector entry that is not an object, and a connector entry
  with a key other than `deny` and `allowWrites` (a typo such as `denny`) deny
  that whole connector. A `permissions` value that is not an object denies every connector. One exception: a connector key that is
  not a valid connector id can match no connector, so it is only logged. Calls
  refused this way say the rules could not be read and to fix `panel.json`, not
  that the operator blocked the tool.
  Each is logged with its path. If `pontix serve` cannot read the file at start,
  it serves no connector tool (and says why in its log; `pontix_status` still
  answers); a running server that cannot read it keeps the rules it has, and
  applies the file as soon as it is readable.
- **Listing and calling.** The same function decides both. A tool is left out of
  the list when a deny that names no account covers it. A deny that names an
  account does not hide the tool: accounts come and go while the server runs and
  tools are not registered again for that, so "denied on every account" cannot be
  kept true at listing time. It is refused at call time, which knows the account,
  with a `not_supported` error that says the operator blocked that tool for that
  account in the control panel, and the call is recorded in the activity. A write
  tool opened only by a panel grant is listed.
- **Live.** `pontix serve` follows the file like the consent. A change
  re-registers only the connectors whose served tools changed, and a call is
  decided against the rules as they are now, at once and even through a tool
  handle that was registered before: the live value is set when the change
  arrives, and only the re-registration waits in the queue behind a slow module
  start. A withdrawn third-party consent is applied the same way, and `pontix
  serve` hands both over on the next poll even while an earlier edit is still
  starting a module (the module changes themselves are applied one edit at a
  time, none lost). When one edit changes the rules and switches a connector on,
  the rules are applied first. `pontix serve <module>` (modules named) reads the
  file once, as it does the consent.
- **A rule that matches nothing is said.** A deny or a grant that names a tool its
  connector does not have (a typo) is logged once as a warning, when the rules are
  read and again only for what is new. Only loaded connectors are checked; a deny
  takes the tool's own or prefixed name, a grant only its own. The panel marks such
  a rule in its list. A file that cannot be reached for any reason other than not
  existing (ENOENT) is unreadable, not absent: a starting server then serves no
  connector tool and a running one keeps its rules. When the file is deleted while
  the server runs, the rules are gone (as before) and the log says so.
- **Removing an account** from the panel drops that account's `allowWrites`, so
  an account added later under the same name does not inherit them. Its denies
  stay.
- External MCP servers keep their own switches for now.

`status.json` also carries `allowWrites`: what `--allow-writes` opens (`true`,
the list as typed, or `false`), so the panel can say a write is open by the
server flag, which only a deny can override.

The matching of one rule, grant or flag entry against a tool and an account
(`denyMatches`, `grantedBy`, `writeGrantedFor`, `onSlot`) lives in `@pontix/core`,
and the engine keeps only the order of the decision. The control panel reads the
rules with those same functions to show, per tool and account, whether it is
blocked and whether a grant or the flag opens it, and edits the rules from each
connector's page (`POST /api/modules/:id/permissions`, see the
[panel README](../packages/panel/README.md#allowing-and-blocking-tools)); a
contract test in the panel compares what it shows with the engine's decision.
Each module in `status.json` also carries `writeBinding`: the primary's name when
the server started and whether `default` meant it then. That is what the engine
matches `--allow-writes` and grants against, and the panel uses it when present
(an older server omits it, and the current name stands in). A running server
that reports no `allowWrites` at all is shown as "not known" for its write tools
rather than "off", and unblocking such a tool still warns; with no server
running, the panel reads the last report as it is, or nothing.

#### Several accounts of one module

A module can serve several accounts of the same service, and no adapter knows
about it. The runtime opens **one session per (module, account)**, each with its
own result cache, and routes a call by an optional `account` argument it injects
into every tool's input and strips before the adapter sees it (a tool whose input
is not a plain object, or that declares its own `account`, is left alone and runs
on the primary). The **rate limiter stays one per module**: the accounts reach
the same upstream, usually from the same address, so they spend one budget.

- **Names**: `^[a-z][a-z0-9]{0,23}$`. No `-` or `_`, so an environment name stays
  unambiguous.
- **Primary account**: the one stored and configured as before, with unsuffixed
  store keys and variables. Only its name is chosen (`accounts.json`, `principal`
  until then; `default` is kept as an alias that a real account of that name
  overrides, and as the label when a named account already holds `principal`). Sessions are keyed by slot, not by name, so renaming it relabels
  the same session.
- **Store layout**: the primary keeps `secrets[module][field]` with AAD
  `module:field`, so existing files read unchanged. Another account lives under
  `module@account` with AAD `module@account:field`, so ciphertext cannot be moved
  from one account to another.
- **Environment**: account `work` reads each declared name with `__WORK`
  appended. Declared names never contain `__`.
- **Discovery**: a module's accounts are the primary, every `module@account` in
  the store, and every suffix found on its declared variable names. A stored or
  suffixed account carrying the primary's name is not served and is reported in
  `pontix_status` as a conflict.
- **Writes**: a grant `module:account` is matched at call time, and a write tool
  registers when any grant matches its module. Grants are bound to the slot a
  name meant when the server started, so renaming the primary live never moves a
  grant to another session.
- **Live reload**: the watcher polls the store and `accounts.json`. Accounts that
  appeared are started, ones that disappeared are retired (closed once their last
  call returns), and an account whose own stored values changed logs in again
  before its session is swapped. A reload that failed is retried only when the
  failure can pass by itself (network, timeout, 5xx), with growing gaps and a
  bounded number of tries. A refusal, such as a wrong password, waits for the
  account's values to change. The working session is kept either way and
  `pontix_status` carries the reason per account.
- **Exclusive sessions**: a connector that declares `exclusiveSession` (its
  upstream kills a session used from two connections) gets at most one open
  session per account on the machine. Each account takes a lock file under
  `~/.config/pontix/locks/` (`<module>.lock`, `<module>@<account>.lock`;
  `PONTIX_LOCKS_DIR` overrides) before it logs in, holding `pid:nonce`, the
  kernel's boot identity and the holder's start time, and gives it back only
  when its last session has closed. A lock is stale when its process is gone,
  the machine rebooted, or the pid now belongs to another process. A `serve`
  that cannot take it reports the account as in use by that pid and keeps
  asking every 2 s, so it takes over within seconds of the other exiting. For
  these connectors a reload **closes the old session before opening the new
  one**: calls in flight get up to 30 s, new calls wait as "reconnecting", and
  reloads run one at a time. The price is the guarantee above: a reload whose
  new login fails leaves the account unavailable (retried) instead of on the
  old session. To use one account from several MCP clients at once, run one
  shared `pontix serve --http` and point the clients at it rather than letting
  each spawn its own stdio server.

#### Why one process is acceptable

Serving every module from one process would normally trade away the isolation
this project depends on: connectors to undocumented services break, and one
misconfigured connector must not take the others down.

Startup is therefore **tolerant**. Each module resolves its own credentials,
opens its own session and runs its own healthcheck inside its own failure
boundary; one that fails is reported as unavailable and its tools stay
unregistered. Each module also gets **its own rate limiter**, because politeness
is owed per upstream and one busy connector must not spend another's budget.

A hub whose chosen modules all fail to start is still a startup failure rather
than a silent empty server. An empty *choice* is different: with every module
switched off the server runs with `pontix_status` alone, so that switching one on
is enough to bring it up.

The set of modules is not fixed at startup. When no module is named, `pontix
serve` follows the panel's switches: enabling an installed module starts it and
registers its tools on every connected client, disabling one removes them and
lets in-flight calls finish before its sessions close, and the client is told
through `tools/list_changed`. Installing, updating or removing an adapter package
still needs a restart, as does `--allow-writes`.

Third-party data is allowed per tool, and live. A tool that declares
`thirdPartyData` is registered only when the operator has allowed it in the
panel (stored in `panel.json` as the kinds they agreed to) or the server runs
with `--allow-third-party-data`, which allows every tool. Allowing or revoking a
tool re-registers that module's tools on every connected client through
`tools/list_changed`, with no restart. Consent covers the kinds the tool
declares now: an adapter update that adds a kind drops the tool until the
operator agrees again.

Server-wide misconfiguration — a malformed rate limit, say —
is read once, outside every module's boundary, so it fails loudly instead of
looking like every connector being broken at once.

### `adapters/*` — the fragile part

One package per service. Each owns its endpoints, its auth flow, its response
mappers, and its fixtures. Versioned independently: a broken adapter is a
broken adapter, not a broken project.

### `@pontix/cli` — the entry point

Loads adapters dynamically, so installing a connector never requires rebuilding
the CLI. Two things can supply one, and the same upward walk finds both:

- `node_modules/@pontix/adapter-<id>` installed next to the CLI, which is what
  `pnpm add` produces and what an operator gets;
- `adapters/<id>` built beside a workspace root, which is what a checkout of
  this project has.

The second exists because the first alone made a working adapter invisible. A
connector could be written, built and passing its tests under `adapters/`, and
`pontix inspect` would still report it missing until somebody also added it to
`packages/cli/package.json`. That second step taught nothing and was forgotten
routinely; the panel's "built, not installed" row was the symptom.

An entry there counts only when it is loadable: the directory name has to be a
module id, the package has to answer to `@pontix/adapter-<that id>`, and its
entrypoint has to exist on disk. Anything else — the `_template` scaffold, a
half-renamed copy of it, an adapter nobody built — is skipped without a word,
because one malformed directory must not decide whether the others can be
served.

**An id found in both is loaded from the installed package.** An installed copy
is one somebody asked for by name, resolved by Node through the package's own
layout; the checkout is the fallback for the adapter that was never added
anywhere. So the directory source can only ever add a module, never change how
an installed one resolves. Inside this workspace the two are the same bytes —
the installed copy is a symlink to the checkout — so the rule only bites where
they could genuinely differ, and there the deliberate install wins.

**The module layer sits above both.** A directory named by `PONTIX_MODULES_DIR`
(default `$PONTIX_DATA_DIR/modules`, so `/data/modules` in the image; unset
means no layer) may hold `active.json`, `{ "<id>": "<version>" }`, and a copy of
that adapter in `adapter-<id>@<version>/`. The copy is used only when its version
is strictly newer than an installed or checkout copy of the same adapter, if
there is one. An id with no such copy is the usual case in the Docker image,
which carries no connector: the layer's copy is then the only one, so it is
resolved and discovered whatever its version (`pontix inspect` reports it with
`layerOnly: true`), and this is how every connector reaches the image. Any
defect in it (bad JSON, a version that is not a plain release, a package whose
name or version disagrees with its directory, an entrypoint outside the version
directory, a missing file) is ignored, and the copy beneath it loads, or the
connector is simply not installed. `pontix inspect` reports such a module as
`install: "layer"`, with `previousVersion` when the layer still keeps the one
earlier version an update replaced (`previous.json`, `{ "<id>": { "version", "keptAt" } }`,
read only while that version's directory is intact and it was kept within the last 7 days), and `layerOnly: true` when
the layer holds the only copy.

A running `pontix serve` follows `active.json` (polled every two seconds, and
free when no layer is configured). It compares what each module resolves to with
the entry the server actually imported at start, including on the first poll, so
a version activated while the server was still starting is not missed. When a
module's resolved entry differs it imports the new version and swaps it in
through the runtime's `replaceModule`: the module's tools leave every connected
client and return from the new code, clients get `tools/list_changed`, and the
old sessions close once calls in flight return. No restart is needed.

The same poll adds and removes connectors the image does not have. An id that
`active.json` names and the server has not loaded is imported and handed to the
runtime's `addModule`, which loads it switched off; the server's list of loaded
modules grows with it, so the panel's choice, which may already name the id,
is applied at the next poll and the module starts serving with no restart. When
`active.json` drops an id that only the layer had, the server calls
`removeModule`: the module is taken down like a disabled one and forgotten. This
is only done while the panel's choice is followed: naming modules on the command
line fixes the set for the life of the process. An unreadable `active.json`
removes nothing. Node cannot unload code it imported, so a removed connector's
module stays in memory until the process restarts, which is also when its files
are deleted.

A swap never trades a working module for a broken one. The new adapter's
credentials are resolved before anything is taken down; if that fails, the
running version is untouched. If the new version then does not start, the
previous one is put back and brought up again, and the swap is refused. (A
module that was not serving before the swap keeps the new version and retries
as any unavailable module does.) A version that fails to load is logged once
and the running one keeps serving; it is tried again with a doubling wait (from
two seconds up to five minutes) without waiting for `active.json` to change. A
version the runtime refuses is logged once and not retried on a timer, because
every attempt takes the serving version down and signs in twice; rewriting
`active.json` tries it again. A change to `active.json` starts every wait over. Removing
an id from `active.json` removes a connector that only the layer had, and swaps back a checkout's copy where there is one (never in the image). Consent is applied
afresh to the new tools, so a tool whose declared third-party data kinds changed
stays off until the operator allows the new kinds.

Adapters under development stay out of the CLI's `dependencies` either way: the
published CLI ships with no connector, and the boundary above still holds.

### The module layer: updating a connector in a container

The image carries the engine only (core, the CLI, the MCP runtime and the
panel) and runs with a read-only root, so every connector is installed from npm
into the module layer, which is the one writable place. A connector or a new
connector version therefore never needs a new image, and it needs no Docker
socket, root or second image either.

**Layout.** In the data volume: `/data/modules/adapter-<id>@<version>/` (the
package's files plus `node_modules/@pontix/core`, a symlink to the image's core,
and its own pinned libraries under `node_modules/.pontix-deps/`), `/data/modules/active.json`
(`{ "<id>": "<version>" }`, written by temp file and rename) and `/data/tuf` (the
Sigstore trust-root cache). The directory is versioned because Node caches ESM by
URL: a swap needs a new path. `PONTIX_DATA_DIR=/data` is set in the image and
reaches both processes the entrypoint starts; `PONTIX_MODULES_DIR` overrides the
layer's location.

The same volume holds `/data/files/`, the file store a connector saves into
through `context.files.save()` (for example a Telegram attachment): one folder per
module (`<module>[@account]/<ref>/blob`), deleted after `PONTIX_FILES_TTL_DAYS`.
The connector never gets a path; the panel serves each file behind its session at
`/files/<module>/<ref>`. The root stays read-only.

The owner can put files in the same store from the panel's Files view, for a
connector to read: they go to `<module>[@account]/uploads/<ref>/`, a folder the
retention sweep never walks (it only descends into 32-hex ref folders, and
`uploads` is not one), so they are never expired; they count toward
`PONTIX_FILES_MAX_TOTAL_BYTES` and the per-file cap. The panel streams the upload
to disk with both caps enforced on the running count. A connector reads only its
own area's uploads, through `context.files.list()` and `open(ref)`, read-only.
The store's directory is a start-up setting (`PONTIX_FILES_DIR`, or a bind mount
at `/data/files`): the server and the panel are separate processes that must
agree on it, so the panel displays it and does not change it. One consequence of
two writers: the server keeps its running total in memory and recounts at each
sweep, so uploads made in the panel show up in it at the next sweep, and a save
that would pass the cap sweeps and recounts before it is refused.

**Resolution.** Covered above. In the image there is nothing under it: the
panel's search for a baked copy (an install under `node_modules`, then
`adapters/<id>` beside a workspace root) finds none, so the set of baked
connectors is empty without any special case, and the layer's copy is the only
one. The same search is what a checkout or an npm install of the CLI uses.

**Live swap.** The panel only writes `active.json`; `pontix serve` follows it and
swaps the module through `replaceModule` with no restart (rules above: nothing
broken replaces something working; a refused version is not retried on a timer).
A connector the layer holds and the server has not loaded is added through
`addModule` the same way, and removed through `removeModule` on uninstall. A
server started with nothing installed (`allowEmpty`, set by the CLI whenever it
follows the panel) serves only `pontix_status` until the first install.

**Installer verification chain** (`packages/panel/src/module-layer.ts`), refusing
and writing nothing at the first failure: the request names only a connector id
and a plain release; the registry manifest and attestations are fetched by
the panel; `sigstore.verify` checks the bundle against the TUF-delivered trust
root with the identity pinned (issuer `https://token.actions.githubusercontent.com`,
SAN `release.yml@refs/heads/main` of `getpontix/pontix`); the signed SLSA
statement must name this package and version, carry the sha512 the registry
publishes, and record that workflow as its build; the tarball is downloaded once
(at most 20 MB), its sha512 compared, and unpacked from those same bytes with
no symlinks, absolute paths or traversal; the adapter's `@pontix/core` peer range
must accept the image's core, otherwise the answer is "needs a new image"; any
library the connector uses comes from `pontix-deps.json` inside the signed
tarball, with each package's exact version and sha512 (see "Versions and what a
published manifest pins"), fetched from the registry's origin, refused on any
integrity mismatch, floating range, install script or native code. No lifecycle
script runs and `npm` is never invoked.

**The previous version and going back.** An install over an active version keeps
the replaced one: its directory stays in the layer and `previous.json` records it
(written after `active.json`, both atomically, so an interrupted pair reads as
"none kept" rather than as a wrong version). Only one is kept per connector: the
next update replaces it and deletes its directory at once, since no server runs
from it. `POST /api/modules/<id>/rollback` (the panel offers it as a discreet "Trouble with vX? Go back to vY" link for 7 days after the update, by the `keptAt` time `previous.json` records with each version; only the offer lapses, the kept files and the route stay) swaps the
two records after checking the kept directory again as a reused install is
checked (complete, its `@pontix/core` peer range accepted by the image, its
libraries intact, its core link refreshed); nothing is downloaded and the running
server follows `active.json` as for an update, so going back again undoes it. It
refuses `no_previous` (409) when none is kept or it is no longer intact, `busy`
(409) while an install is queued or running, and `core_incompatible` when the
image's core moved on.

**Uninstall and cleanup.** Uninstall removes the id from `active.json`, so the
server removes the connector (and the panel switches it off), and drops its kept
previous version, whose directory is deleted at once. The active version
directory stays, because a running server may import files from it lazily.
Cleanup runs once, when the panel starts (before anything is served): it deletes
directories neither `active.json` nor `previous.json` references and interrupted
temp directories. The panel's start-up log reports it
(`module layer ready: N stale directories removed.`).

**Offline.** A fresh or lost volume has an empty layer, so its first start needs
the network: the start-up install and the Install button contact
`registry.npmjs.org` and `tuf-repo-cdn.sigstore.dev`. A volume that already holds
the connectors keeps working offline: the CLI resolves them from
`active.json` and the version directories in `/data/modules` with no request, the
start-up install only acts on enabled ids the layer lacks, and the trust root is
read (from the `/data/tuf` cache) only when something is installed.

**The initial choice.** The first time the panel starts with no `panel.json` it
records one with every connector the layer holds at that moment enabled (none on
a fresh volume), written atomically and never again. From then on the ordinary
recorded-choice rules apply, so a connector installed later starts switched off
until it is enabled. A deployment upgrading from an image that baked its
connectors and never recorded a choice therefore comes back with an empty layer
and installs from the panel (`packages/panel/src/initial-choice.ts`).

**Installing what is enabled, at start.** After the panel is listening it
compares the ids enabled in `panel.json` with what `pontix inspect` lists (the
layer) and installs each missing one at the newest release whose `@pontix/core` peer range accepts the image's core (not blindly `latest`, which may need a newer core) through
the same `ModuleLayer.install`, so a fresh or upgraded volume gets its enabled
connectors without a click. It lives in the panel because the panel owns the
config and the installer; `pontix serve` never blocks on the network and picks
each connector up through the layer watcher. Failures are kept per connector
(`GET /api/modules` reports them as `pendingInstalls`), retried at most six times
per start (now, then 1, 2, 4, 8, 16 minutes) when the cause is transient, never
retried when the package itself was refused, and skipped entirely with
`PONTIX_PANEL_MODULE_UPDATES=false`. See `packages/panel/src/startup-install.ts`.

**Trust model.** Without this, changing the code that runs needs the host. With
it, whoever holds the panel passphrase can change which official,
provenance-verified connector version runs, and which official connectors run at
all, with no new image. They cannot run anything this
repository's release workflow on `main` did not build and sign; the guarantee is
only as strong as that workflow and the npm account behind it, and it says the
code is authentic, not harmless.

**Off switch and network.** `PONTIX_PANEL_MODULE_UPDATES=false` removes the
buttons and the start-up install, and since the image carries no connector, no
connector can then be added; outside a container the layer is off. Installing contacts `registry.npmjs.org` and
`tuf-repo-cdn.sigstore.dev` (the trust root, cached under `/data/tuf`), nothing
else: the signed bundle travels with the registry's attestations, so
verification needs no further request. The update check itself (`registry.npmjs.org`,
`api.github.com`) is separate and is switched off by `PONTIX_PANEL_UPDATE_CHECK=off`.

### Versions and what a published manifest pins

Inside this workspace every sibling dependency goes through pnpm's workspace
protocol, and the spelling is load-bearing because it is rewritten at publish
time. Measured by packing an adapter with core at `0.1.0`:

| In the repository | What `pnpm pack` publishes |
| --- | --- |
| `workspace:*` | `"0.1.0"` — an exact pin |
| `workspace:^` | `"^0.1.0"` — a range |

**Every `dependencies` and `peerDependencies` entry uses `workspace:^`.** An exact pin is not a
stricter version of the same thing. Publish a core bugfix, publish a connector
against it, and an operator holding an older CLI ends up with two copies of
`@pontix/core`, because two exact requirements cannot both be satisfied by
one. Two cores is two zods, and a schema built by one fails every `instanceof`
the other makes — the failure `packages/core/src/zod.test.ts` exists to catch,
arriving one level up.

**Adapters declare core as a peer dependency**, with no `dependencies` of their
own, and repeat it in `devDependencies` so local builds and tests resolve it.
The host checks `error instanceof PontixError`; with core as a regular
dependency, a version skew installs a second copy and that check silently fails
across the two. A peer resolves to the single copy the CLI already holds.

Other `devDependencies` keep `workspace:*`. They are never installed by a
consumer, so their spelling reaches no one, and the copy in this checkout is the
honest answer for a developer dependency.

**No package sits at `0.0.x`**, and that is the same rule rather than a second
one. Semver narrows the caret as leading zeros accumulate: `^1.2.3` allows any
`1.x`, `^0.2.3` allows any `0.2.x`, and `^0.0.3` allows only `0.0.3`. A package
left at `0.0.0` therefore publishes an exact pin however its dependents are
written, and the protocol alone would have changed nothing.

Both are checked by `packages/cli/src/publish-contract.ts`, so neither can
regress quietly on the way to a release.

## Key decisions

| Decision | Reason |
| --- | --- |
| Adapters declare tools, runtime registers them | Protocol changes touch one package, not every connector |
| One process serves every module | A client needs one entry, and adding a service is installing a module |
| Startup tolerant per module, limiter per module | One process must not mean one shared fate or one shared budget |
| Zod schemas on both input and upstream responses | An upstream shape change fails loudly instead of returning garbage |
| Rate limiter lives in core, not in adapters | Politeness cannot be opted out of |
| Credentials resolved per adapter and account (store, then environment) | No shared secret store, no cross-adapter leakage |
| `readOnly` enforced by the runtime, and a write can be granted per module or per tool | A wrong write against a real account is not undoable, and allowing one connector to write should not allow all of them |
| Auth lifecycle in core, auth flow in the adapter | Every service authenticates differently, but they all expire, recover and give up the same way |
| A rejected login latches instead of retrying | Retry-forever hides a wrong password and abuses an endpoint we do not own |
| `sourceKind` declared per adapter | Sets the maintenance expectation honestly: `gcal` is `official_api`, the others `private_api` |
| A built `adapters/<id>` is discovered, installed packages win ties | Building a connector is enough to run it; adding one can never change what an install already resolves |
| `country` optional, absent when the service is not national | A connector that works anywhere has no country, and inventing one hides it from most of the people it serves |
| Published dependencies and peers range (`workspace:^`), and no package sits at `0.0.x` | An exact pin installs a second copy of core the day a bugfix ships, and two cores is two zods |
| Adapters declare `@pontix/core` as a peer, never a dependency | One shared core instance, so `instanceof PontixError` holds between the host and every connector |
| A credential field can be `testOnly`: environment only, never listed or stored by the panel | A stub base-URL override decides which host credentials are sent to, so it is for automated tests, not for the person using the panel |
| Adapters import `@pontix/core/adapter`, hosts import the root | The root carries `SecretStore`; a connector that reached it could read every other connector's credentials off disk |
| One session per account, one limiter per module | Accounts are separate logins, but they share an upstream and an address, so politeness is owed to the service |
| Primary account keeps the old store key and variables; others are `module@account` and `FIELD__NAME` | Existing stores and env files read unchanged, and AAD ties ciphertext to its account |
| A refused reload is not retried until the credentials change | A wrong password retried on a timer is a login upstream every few minutes, which is how an account gets locked |
| Adapters never touch the disk; core hands each one a file store, and the panel serves what it holds | Where a file lives is the host's business (a folder the owner mounts, shown but not changed in the panel), and a connector that wrote paths could read or overwrite another's files. The one thing a connector reads back is the owner's uploads to its own area, by an opaque ref |
| Logs go to stderr | stdout belongs to the MCP stdio transport |

## Data normalisation

Deliberately **not** in the first cut. Adapters return their own normalised
shapes. Cross-service features — price comparison, history, alerts — need a
shared vocabulary and a store, and that is a separate layer to design once two
or three adapters actually exist and their real shapes are known.
