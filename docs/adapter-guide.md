# Writing an adapter

## 1. Check the source, in this order

Always take the most stable option available:

1. **Official API** — documented, versioned, with terms you can read.
2. **Authorized export or integration** — data export, partner feed, webhook.
3. **Private API** — the endpoints the service's own web or mobile client uses.
4. **Browser automation** — last resort, slow and brittle.

Whatever you land on goes in `sourceKind`. Do not label a private API as
official; that number is what tells a user how much to trust the connector.

Two more labels sit beside it in the manifest, and both exist so a catalogue
never has to keep its own table of service ids. `category` says what kind of
service this is and is required. `country` is an ISO 3166-1 alpha-2 code and is
optional — set it when the service is national, leave it out when the connector
reaches the same API from anywhere. Leaving it out is a declaration, not a gap:
the parked `playtomic` connector had no country because one account plays in a dozen of them, and
writing `ES` there would hide a working connector from everyone else.

The live catalogue in the panel reads the same two facts from npm, before the
package is installed, so they are repeated in the adapter's `package.json`,
together with where the service's icon lives and a sentence about it in each
language the panel speaks:

```json
"pontix": {
  "displayName": "Wallapop",
  "category": "marketplace",
  "icon": "https://web-static.wallapop.com/nextjs/next-assets/pwa/apple-icon-180.png",
  "descriptions": {
    "en": "Searches listings, reads profiles and manages your favourites.",
    "es": "Busca anuncios, consulta perfiles y gestiona tus favoritos."
  }
}
```

`displayName` is the name the catalogue shows. `category` is one of the
`AdapterCategory` values in `packages/core/src/adapter.ts`: `supermarket`,
`marketplace`, `sport`, `telco`, `delivery`, `utility`, `transport`, `calendar`,
`messaging`, `jobs`, `developer`, `infrastructure`, `search`, `productivity` or `other`. Keep both in step with the manifest; the adapter
contract test (`packages/cli/src/adapter-contract.test.ts`) fails when the field
is missing or malformed. The catalogue lists only packages named
`@pontix/adapter-*`, so the package name has to follow that scope too.

`descriptions` is what the panel's catalog shows on the connector's tile, in the
panel's language. Write one sentence per locale, `en` and `es` both (the contract
test requires them), of at most about 100 characters, saying what a person gets:
no "Pontix connector for" opening and no jargon such as "(private API)". Locale
keys look like `en`, `es` or `pt-BR`; an entry that is not a non-empty string is
ignored, and each text is capped at 300 characters. The panel picks
`descriptions[<panel language>]`, then `descriptions.en`, then the package's own
`description` (the npm text, with a leading "Pontix connector for X:" removed), so
a connector without the field still shows something.

`icon` is required and is an `https:` URL to the service's own icon, on its own
domain or a CDN it already uses for it. This repository and its npm packages
never carry a third party's logo, so the panel downloads the official icon at
runtime, once, and caches it. Rules the contract test enforces and the panel
re-checks before writing a byte:

- `https:` only, no credentials in the URL, path ending in `.png`, `.ico`,
  `.webp`, `.jpg` or `.jpeg`. **No SVG**: the panel serves a fetched icon from
  its own origin, where an SVG could carry script.
- The file must really be that raster type (magic bytes, not just the
  extension or `Content-Type`) and at most 512 KiB.
- Prefer an `apple-touch-icon` or a PNG favicon of at least 64 px, found in the
  `<link rel="icon">` tags of the service's own site. Open the URL and check the
  response is `200` with an image type; an `.ico` that is really a PNG is
  refused by the panel, so pick the file whose type matches.
- A site behind bot protection may answer a plain request with an HTML challenge
  instead of the image. For a connector that declares `browserOrigins` (see the
  real browser section) and whose `icon` is on one of those origins, the panel
  tries the plain request first and, if it fails or does not return an image,
  fetches the same path through the real browser from a page of that origin. The
  same rules apply to what comes back. Any other connector is unchanged.
- Repeat `browserOrigins` in `package.json` under `pontix` (the same list as the
  manifest's). The panel's live catalog reads the published manifest, not the
  adapter, so without it a connector that is not installed yet gets no icon
  from a site that refuses plain requests.

## 2. Scaffold

```bash
cp -r adapters/_template adapters/<service>
```

Rename the package to `@pontix/adapter-<service>` and replace every `EXAMPLE`
marker. The rename is not cosmetic: the CLI discovers `adapters/<service>` only
when the package answers to `@pontix/adapter-<service>`, so a copy still called
`adapter-template` is silently ignored rather than served under a prefix its
tools do not use.

Three more things carry the template's name without an `EXAMPLE` marker. The
first is checked by the contract test; the other two it cannot judge, so check them yourself:

- `ADAPTER_ID` in `src/mappers.ts` must be `<service>`, the directory name. It
  is the connector's id and the prefix of every tool name
  (`template_search_items`). Left alone, `pontix inspect <service>` still finds
  the package but reports it under the id `template`, and it shadows the
  template. The contract test fails a publishable adapter whose `ADAPTER_ID` or
  package name is not its directory.
- The `env` of each credential (`PONTIX_TEMPLATE_API_KEY`) becomes
  `PONTIX_<SERVICE>_<FIELD>`, see [section 3](#3-declare-credentials).
- `pontix.displayName`, `category`, `icon` and `descriptions` in `package.json`, and
  `displayName`, `homepage` and `category` in `src/index.ts`, belong to the
  service you are writing, not to the template.

The template's `package.json` already declares what the contract wants:
`@pontix/core` as a peer dependency **and** as a dev dependency, both as
`workspace:^`. Keep it that way. Never write `workspace:*`: pnpm publishes it as
an exact pin (see [docs/releasing.md](releasing.md)).

Then, from the repository root:

```bash
pnpm install                              # links the new workspace package
pnpm build                                # the CLI only sees a built adapter
pnpm --filter @pontix/adapter-<service> test
pnpm --filter @pontix/cli test            # the adapter contract test, over every manifest
node packages/cli/dist/index.js inspect <service>
```

`pontix inspect` and `pontix serve` find the adapter once it builds. Nothing has
to be added to `packages/cli/package.json` for a connector in this repository to
run. Check the inspect output: the `id`, the tool names, the credential `env`
names and the `icon` should all be yours.

The template already has the layout every connector uses:

```
mappers.json      where each field is read from — data, not code
src/mappers.ts    the connector's id, and the definitions loaded off disk
src/shapes.ts     what the tools promise — code, not data
src/session.ts    what a tool is handed, and how it is built
src/auth.ts       the AuthFlow, when the service issues a token from credentials
src/tools/        one file per tool
src/index.ts      the manifest, and nothing else
```

**One file per tool**, holding its input schema, its descriptions, the transform
nobody else uses, and `execute`. A tool is the unit somebody adds, so it is the
unit a file holds — and it is the unit `docs/connectors.md` documents, so the
table there maps to files one for one. A transform two tools share moves to
`shapes.ts`; that is the only reason anything leaves a tool's own file.

`src/index.ts` then holds the manifest alone. Playtomic's (now in `adapters/_parked`) was 247 lines with the
tools, the session and the manifest in it; the four tools that came out of it
average forty.

Two rules that keep the split from becoming a cycle: a tool imports the session
*type* from `session.ts`, never from `index.ts`, and the connector's id lives in
`mappers.ts` — the one module that imports nothing else in the package.

### What an adapter may depend on

**`@pontix/core`, and nothing else.** That is enforced: a test walks every
manifest under `adapters/` and fails when one declares anything more.

There is one narrow way around it, and it is not open to you by asking for it:
`ADAPTER_DEPENDENCY_EXCEPTIONS` in `packages/cli/src/adapter-contract.ts` names
an adapter id and the exact libraries that adapter may depend on, each with the
reason it cannot be done without one. Today that is `telegram` and
`@mtcute/core`, `@mtcute/wasm`, `@fuman/node` and `@fuman/net` (not `@mtcute/node`, which hard-depends on a native SQLite module), because Telegram's user API is a binary protocol with no HTTP
endpoint to reach through core. An excepted library must be pinned to an exact
version (`0.32.8`, never `^0.32.8`), because the operator reviewed one version
of code that runs beside their credentials. Every other adapter stays under the
strict rule; widening the map is a maintainer decision, made one adapter at a
time.

The reason is not tidiness. An adapter is arbitrary code loaded into the
operator's process, beside every other adapter's credentials, and Pontix is
meant to accept connectors written by people the operator has never met.
Installing a connector must not also mean installing whatever its author chose
to depend on — a connector does not need to write `fetch` to reach the network,
only to declare a dependency that does. Constraining what an adapter imports
while leaving its dependency list open constrains nothing.

So core hands over everything an adapter is allowed to use, `zod` included —
through `@pontix/core/adapter`, never the package root:

```ts
import { defineTool, z } from "@pontix/core/adapter";
```

There is exactly one zod in the tree, and `packages/core/src/zod.test.ts` pins
it. Two copies produce two sets of classes, and a schema built by one fails
every `instanceof` the other makes — which shows up as a schema that stopped
working for no visible reason, not as a version conflict.

`devDependencies` are not judged. They never reach the operator's process, and
policing them would mean an adapter could not have tests.

### Why the import is `@pontix/core/adapter` and not `@pontix/core`

The package root is the **host's** surface. It carries `SecretStore`, the key
resolution that opens it and the environment resolution that fills it. A
connector that imports it can open the credential store on disk and read
**every other connector's** credentials — the runtime scrubbing the
environment does not help, because the store is a file.

`@pontix/core/adapter` is the same package without that half. It carries
everything the existing connectors actually use and nothing that opens a store,
and a test fails when any file under `adapters/*/src` imports the root, whether
as a static `from`, a dynamic `import()` or a `require()`.

A comment naming `@pontix/core` is fine. Prose is not an import, and a check
that failed on one would only teach people to word their comments around it.

**What this does not do, said plainly so nobody relies on more than is there.**
A subpath declares a boundary; it does not enforce one. A connector determined
to reach the store can still build the specifier at runtime, and Node will
resolve it, because the package is in the tree for the host's sake and no
static pass can read a string that does not exist until it runs. What the split
buys is that crossing stops being ambient and becomes a deliberate, visible
act. Preventing it outright needs one process per connector, which Pontix does
not do today.

**When a connector genuinely needs a library** — an XML parser, something
cryptographic — do not add it to the adapter. Open the question: either core
grows that capability deliberately, or the allowed list widens on purpose, in
`packages/cli/src/adapter-contract.ts`. The rule only moves one way. Loosening
it later breaks nobody; tightening it later breaks everyone who already
installed a connector.

## 3. Declare credentials

Every field goes in `credentials.fields` with an explicit `env` name of the
form `PONTIX_<SERVICE>_<FIELD>`. Read them only from `context.credentials`.
Mark anything sensitive `secret: true` so it is redacted.

Never read `process.env` directly, never write a credential to disk, never log one.
The one way to save a credential is `context.persistCredential`, for a value the
upstream rotated — see [When the service rotates a credential](#when-the-service-rotates-a-credential).

**Accounts need nothing from you.** Users can run several accounts of your
connector, and the runtime creates one session per account with that account's
own `context.credentials`. Write the adapter as if there were one. The primary
account is named `principal` (`DEFAULT_ACCOUNT` in `packages/core/src/accounts.ts`);
`default` is only its legacy alias, so it is never an account name you choose or
document. Two consequences:

- **Every declared field is per account**, not only the secrets: a base URL or an
  OAuth client id is read from the account's own value, with no fallback to the
  primary's. Declare a field only if it can be different for another account, and
  document defaults in the adapter, not by expecting the primary's value.
- Keep state in the session, never in module scope: two accounts of your adapter
  run side by side in one process, and a module-level token cache would hand one
  account the other's token.

Declared `env` names must not contain `__`, which is how the runtime tells
`PONTIX_WALLAPOP_REFRESH_TOKEN__WORK` (account `work`) from a field name.

## 4. Declare how you authenticate

If the service needs credentials, implement `AuthFlow` and hand the resulting
`AuthSession` to your `HttpClient` as `auth`. You then never think about tokens
again: every request carries fresh headers, and a rejected one is recovered
once before the failure reaches your tool.

```ts
const auth = new AuthSession<Token>(
  {
    async login(ctx) {
      const payload = await loginClient.requestJson<unknown>("/auth/tokens/", {
        method: "POST",
        body: { username: ctx.credentials["email"], password: ctx.credentials["password"] },
      });
      // The login response goes through the same mapper as every other
      // response. See below for why.
      const mapped = applyMapper(MAPPERS, "token", payload, ADAPTER_ID);
      return {
        token: { access: mustHave(mapped["access"], "The login response", payload) },
        // Return `expiresAt` when the service publishes one — it buys proactive
        // renewal instead of a request that fails first.
        ...lifetime(mapped),
      };
    },
    authorize: (token) => bearer(token.access),
  },
  context,
  ADAPTER_ID,
);
```

**Read the login's fields through `mappers.json`, not with a hand-written
chain.** It is tempting to write `body.access_token ?? body.accessToken ?? …`
and be done, and both real connectors did exactly that — one with two constant
arrays and its own dotted-path reader, the other with a thirteen-key interface
and five `??` chains. What that cost:

- **`pontix capture` could not see it.** The login is the response whose field
  names are *least* confirmed — nobody captures a login twice — and it was the
  only one the command that exists to confirm field names could not observe.
- **A rename needed a release.** The whole point of `mappers.json` is that a
  fact about somebody else's API is data. The login was the one place where it
  was a program.
- **Drift could not report it.** A login that stops matching is the most
  disruptive shape change there is, and it arrived as a bare error.

Mark the fields you cannot work without as `required`, so the engine reports a
200-without-a-token as `upstream_changed` — a shape problem, not a credential
one; wrong credentials arrive as a 401 and become `auth_failed`. Then **check
them again in code** with a small `mustHave`. That is not belt-and-braces for
its own sake: `mappers.json` is editable data, and `String(null)` is a bearer
token with the literal value `"null"` sent to a real service. A mutation proved
that path was open.

Add `renew` only if the service offers something cheaper than a full login.
Give renewal its **own** mapper: it promises different things — it never repeats
the user id, and it may or may not rotate the refresh token — so sharing one
definition would force the login's required fields to be optional.
Do not implement expiry tracking, retry-on-401, or a re-login mutex yourself —
core already does all three, and doing it per adapter is how one connector ends
up hammering a login endpoint.

**Redirects stay on the origin they were meant for.** `HttpClient` follows
redirects itself (up to 10). On the origin of the request it sent, every header
goes along, including a credential you carry in a custom one such as `x-api-key`.
On a hop to any other origin it sends none of your headers, whatever they are
called, except `accept`, `accept-language`, `user-agent` and, while a body is
still sent, `content-type`. A hop back to the original origin gets them all
again. `fetch` alone would drop only `Authorization` and `Cookie` there.

### When the service rotates a credential

Some services hand back a new credential while you use the old one: Keycloak
may return a new `refresh_token` on every exchange, and a session-based
protocol renews its session string. If the service revokes the old value on
use, dropping the new one locks the user out on the next start.

Save it with `context.persistCredential(field, value)`. You never get the
credential store; this call is the whole interface, and its full contract is the
TSDoc on `AdapterContext`. What matters when writing an adapter:

- **Only a declared field**, and never an empty value. Either throws
  `invalid_input`: it is a bug in the adapter, so let it surface instead of
  catching it.
- **It may refuse without throwing**: when the operator supplied the field
  through the environment (a stored value would silently shadow it), when there
  is no store, or when your session is no longer served. Storage failures are
  logged by the runtime and do not fail your call. You do not need to log
  around it.
- **`context.credentials` stays frozen.** Keep the new value in your session
  and use it for the next exchange; the stored copy is for the next start.
- **Serialize your own refreshes.** Two tool calls can refresh at once; with a
  single-use token, the second exchange spends a token the first already
  rotated. Make the exchange single-flight within the session.
- **Keep that state per session**, never in module scope: one flow per
  `AdapterContext`, as in [section 3](#3-declare-credentials).
- The write is synchronous on the store's lock and bounded by its timeout, so
  call it once per rotation, not on every request.

Your own write never makes your session log in again. `pontix check` and
`pontix capture` persist through the same rules, so a check that rotates a token
does not lose it. Wallapop's `auth.ts` is the reference.

### When sign-in needs the person at the terminal

Some sign-ins cannot be a pasted value: a QR code to scan, a code sent by
message, a notice the person must accept. Declare
`interactiveLogin(io, current)` on the adapter and `pontix login <module>` runs
it, with a terminal behind `io`:

- `io.say(text)` prints a paragraph; `io.ask(prompt, { secret: true })` reads an
  answer without echoing it; `io.confirm(prompt)` returns true only for an
  explicit yes; `io.showQr(payload)` draws a QR code and prints the payload as
  text; `io.signal` aborts when the person presses Ctrl-C.
- `current` holds the declared credential fields that already resolve for the
  account (the store, then the environment), `undefined` where there is nothing.
  Use it to skip a question already answered.
- `io.locale` is the language the person reads (`"es"`, `"en"` when nobody
  said; `pontix login --lang es` sets it, the panel passes the page's). Say and
  ask in it where you can and in English where you cannot, the way a tool's
  `descriptions` falls back to its `description`.
- **Return only declared field names, with non-empty values.** Pontix checks
  them with the same rules as `persistCredential`, stores them the way the
  browser login stores a refresh token, and prints their names, never their
  values. The adapter never sees the store.
- **A field set through the environment is refused**: a stored value would
  shadow the variable, so the login stops and asks the person to unset it.
  Nothing is stored when any returned field is refused.
- **Never print a secret**, and stop when `io.signal` aborts. Throwing gives up
  and stores nothing.

The command refuses to run unless stdin and stdout are a terminal. A connector
that declares both `interactiveLogin` and `oauth` gets the interactive login.

**Fields the login stores.** Mark a credential field `setBy: "login"` when the
login produces it (a session string, say) or asks for it itself (Telegram's
`api_id` and `api_hash`, with the link to get them). The panel then shows it as
set or unset and offers no input for it, so each value is asked for in one
place, and `pontix inspect` reports it, along with `interactiveLogin: true` for
the module. When every field of an account is marked, the panel drops Save for
that account and makes Connect its main button.

**Test-only fields.** Mark a field `testOnly: true` when it exists only so an
automated test can point the connector at a local stub (a base URL, say). It is
still read from its environment variable like any other field, but the panel
never lists it, stores it or asks for it, and `pontix inspect` reports it with
`testOnly: true`.

**Driving it without a terminal.** `pontix login <module> --io=json [--lang <code>]` runs the
same `interactiveLogin` for a front end such as the panel, skipping the terminal
check. Stdout carries one JSON object per line and nothing else (logs go to
stderr); answers come back on stdin, one JSON object per line:

| Event (stdout) | Answer (stdin) |
| --- | --- |
| `{"type":"say","text":"…"}` | none |
| `{"type":"ask","id":"1","prompt":"…","secret":true}` | `{"id":"1","value":"…"}` (a string) |
| `{"type":"confirm","id":"2","prompt":"…"}` | `{"id":"2","value":true}`: only boolean `true` is a yes |
| `{"type":"qr","payload":"…"}` | none |
| `{"type":"done","ok":true,"message":"…"}` | none; always the last line |

Answer values are never written back to stdout, stderr or any log. A line that is
not JSON, or that answers an id no question is waiting on, is ignored. Closing
stdin or SIGTERM aborts the login: `done` with `ok: false`, exit status 130, and
nothing stored. Any other failure exits 1, also with a `done` event. `--io`
accepts only `json`; a connector without an interactive login is refused.

The panel is the front end that uses this: a connector that declares
`interactiveLogin` gets a **Connect** button, and the panel relays these events
to the page (a `qr` payload becomes an image served from the panel, never text)
and the page's answers back to stdin. Nothing about it is connector-specific,
so the same declaration is all a connector needs.

### When the person signs in on the service's own website

Some sign-ins cannot be driven from a server at all: Mercadona's login sends a
reCAPTCHA token only a browser mints, and Pontix never mints one. If the website
hands the browser a token you can keep (a refresh token in a sign-in response),
declare it as **data** with `browserLogin`, and no adapter code runs near the
browser:

```ts
browserLogin: {
  startUrl: "https://tienda.mercadona.es/",
  capture: { method: "POST", path: "/api/auth/tokens/", field: "refresh_token", into: "refreshToken" },
},
```

`pontix login <module>` opens a visible browser at `startUrl`; the person signs
in themselves. During the sign-in Pontix only listens (data calls are separate, see
"When the site only answers a real browser"): a response is captured when its method is
`capture.method`, its URL is on the **same origin as `startUrl`**, its path
**equals** `capture.path` and its status is 2xx. A wrong password answers 4xx,
so the wait goes on. The body must be a JSON object and `capture.field` a
top-level, non-empty string in it; a matching response without it ends the login
with an error. Nothing else is read: no request body, no cookie, no local
storage, no other field. The value goes into the declared credential `into`
(mark it `setBy: "login"`) through the same store path and checks as
`interactiveLogin` (declared field, non-empty, a field set by the environment is
refused, all or nothing), and it is never printed. The window closes after the
capture; closing it earlier, Ctrl-C or the five-minute timeout stops the login
with nothing stored.

`pontix inspect` reports `interactiveLogin: true` for such a connector, so the
panel offers **Connect** and runs `pontix login <module> --io=json` exactly as
for an interactive login; it is a login-only account when every field is
`setBy: "login"`. `validateBrowserLoginSpec` refuses a non-https start URL, a
path with a query, and a target that is not a declared field before a browser
opens. (For a service the person hosts, and a token returned as plain text, see
the next section.) A connector that declares `interactiveLogin` as well gets that one.
Mercadona's `refreshToken` is the reference.

### When the person hosts the service

Woodpecker, Gitea, Jellyfin: every person runs their own copy at their own
address, so the connector cannot name the host. Mark one credential field
`kind: "serverUrl"` and Pontix treats it as the one place the token is sent:

```ts
credentials: {
  fields: [
    { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", description: "Address of your server", secret: false, required: true, kind: "serverUrl" },
    { name: "token", env: "PONTIX_CI_TOKEN", description: "Your API token", secret: true, required: true, setBy: "login" },
  ],
},
```

At most one field has the kind, and it is required and not secret. Core checks
the value in one place, with the same rule in the CLI, the panel and the
session: **https only; no user name, query or fragment; a sub-path is fine
(`https://host/ci/`) but `..`, `.`, empty segments, backslashes and encoded
slashes or dots are refused.** Private hosts and IP addresses are allowed, since
this is for homelabs. The adapter gets the value **already normalised** (lower
case host, default port dropped, trailing slash), so pass it to `HttpClient` as
`baseUrl` as it is. A stored or environment value that fails the check stops the
session before it is built.

**Signing in against it.** Give `startUrl` as a path on that address, and
`capture.path` is then relative to it too, sub-path included:

```ts
browserLogin: {
  startUrl: { from: "serverUrl", path: "/user/cli-and-api" },
  capture: { method: "POST", path: "/api/user/token", body: "text", into: "token" },
},
```

With the server at `https://host/ci/`, the browser opens
`https://host/ci/user/cli-and-api` and the response of
`POST https://host/ci/api/user/token` is captured. A string `startUrl` works as
before. The relative form without a `serverUrl` field is a declaration error.

**`capture.body`.** `"json"` (the default) keeps one top-level string `field`,
as above. `"text"` keeps the **whole body** for a service that answers with the
token as plain text; `field` must be absent. Because that keeps more, it is
strict: `Content-Type: text/plain` only (a charset is fine), one line of visible
characters after one trailing newline, at most 2048 characters, and no `<` or
`>`. Anything else on the matching response ends the login with an error and
stores nothing. The value is never printed, and never part of an error.

**What the person sees.** `pontix login <module>` asks for the address first
(Enter keeps the saved one), then opens the browser on it. In the panel the
person saves the address in the credential form, then presses Connect; without a
saved address Connect says so. The address and the token are stored together.

**Changing the address discards the token.** When the saved address becomes a
different one (or is cleared), every secret and every `setBy: "login"` value
saved with it is dropped in the same write, in the panel, in `pontix login` and
per account. Otherwise the old server's token would be sent to the new address.
A failed sign-in stores nothing, so the old address keeps its old token, and a
sign-in that ends after the saved address changed (saved in the panel while the
browser was open) stores nothing either. The sign-in always records the address
its token came from, **also when that address came from an environment
variable**, so a later change drops the token with it. The saved address
wins over the environment's, like any saved value. If the two differ, secrets
the environment supplies are not used, because they belong to the other server;
the saved ones still are. To move to the environment's address, clear the saved
one.

When the page cannot reach a server the person typed (name not found,
connection refused, a certificate error), the sign-in ends with a message that
does not repeat the address. A connector with a fixed `startUrl` behaves as before.

`pontix inspect` reports the field's `kind`, so the panel never loads adapter
code. An older panel or CLI that does not know the kind shows a plain field.

### When the site only answers a real browser

Some sites sit behind bot protection that a plain request never passes: the
page runs JavaScript that mints cookies, and the data calls need them. Pontix
does not fake that. If a real browser passes it normally, the connector may run
its data calls **in that browser**, for the owner's own low-volume use. The
sign-in stays listen-only; only data calls run as same-origin fetches in a page,
and only for declared origins. Declare the origins as data, and use
`context.browser`:

```ts
browserOrigins: ["https://www.example.test"],
```

```ts
async createSession(context) {
  const browser = context.browser;
  if (browser === undefined) {
    throw new PontixError("not_supported", "This connector needs a browser: set PONTIX_LOGIN_CDP_URL or install Chrome.");
  }
  // ...
  return {
    async search(date: string) {
      const page = await browser.open("https://www.example.test/");
      try {
        const res = await page.fetch(`/api/journeys?date=${encodeURIComponent(date)}`);
        return JSON.parse(res.text);
      } finally {
        await page.close();
      }
    },
  };
}
```

`browserOrigins` is a non-empty list of https origins (no path, query, fragment
or credentials, no duplicates); `validateBrowserOrigins` refuses anything else.
`context.browser` exists only when the connector declared it **and** the process
has a browser (the compose `browser` service through `PONTIX_LOGIN_CDP_URL`, or
a Chrome it can start); otherwise it is `undefined`, so check it. `open(url)`
loads the page, runs the site's own JavaScript, and refuses any origin you did
not declare. The one thing a page does is `fetch(path, init)`: a same-origin
request run inside the page with the page's own cookies, answering `status`,
`contentType` and `text`. `path` starts with a single `/`. A connector's pages
share one browser context while the server runs, so cookies persist between
calls.

Two more things a page offers. `page.url` is the page's URL once it loaded
(redirects followed), so you can tell it landed on a challenge page instead of
the one you asked for. And `fetch` also takes an absolute https URL whose origin
is **another declared origin** (`https://api.example.test/search` from a page on
`https://www.example.test`): the page makes a CORS request itself, **without
cookies**. Anything not declared throws `invalid_input`.

The rule is real-browser navigation plus same-origin fetch, and nothing more.
**Never** forge a token, copy cookies the browser minted into `session.http`,
spoof the browser's fingerprint or solve a CAPTCHA, and do not look for a way to
evaluate script in the page: there is none on purpose.

### When the API wants the token the site's own page holds

If the site's web app keeps its access token in `localStorage` or
`sessionStorage`, declare where, and the runtime signs `page.fetch` calls with
it (`BrowserAuthSpec` in `@pontix/core`; `validateBrowserAuth` refuses an unsafe
one). It is data: **the runtime reads the key and adds the header, the adapter
never sees the token.**

```ts
browserOrigins: ["https://app.example.test", "https://api.example.test"],
browserAuth: {
  origin: "https://app.example.test",
  storage: "localStorage",
  key: "session-store",
  jsonPath: "auth.accessToken", // dot path, at most 5 deep; omit for a raw value
  expiresPath: "auth.expiresAt", // unix seconds, milliseconds or an ISO date
  scheme: "Bearer",              // omit to send the raw token
  hosts: ["https://api.example.test"],
  signInOrigins: ["https://auth.example.test"], // optional, see below
},
```

`origin` and every `hosts` entry must be in `browserOrigins`; hosts are at most
four https origins on a real domain name, and only a fetch to one of them, from a
page of `origin`, is signed. Open a page of `origin`, then
`page.fetch("https://api.example.test/v1/x")`; an `authorization` header you pass
is replaced. `signInOrigins` (optional, at most four, same rules as `hosts` but not
needed in `browserOrigins`) lists hosts the site's sign-in passes through, such as an
OAuth page the site's own tab navigates to in place. Pontix only recognizes a tab
there: a connection test finding one (and none on `origin`) answers `auth_required`
without opening a page, and the panel's "open browser" focuses it. Nothing is ever
read from, fetched on or navigated on them. When the token has expired or the API answers 401, the runtime
reloads the page once (one reload shared by parallel fetches) and retries once;
a new token is used at once, a still-valid unchanged one gets 2 s to be replaced,
and a missing or expired one is waited for up to 15 s. Storage is read only while the page is exactly on `origin`. With no usable
token the call fails with `auth_required` (the owner signs in to the site in the
Pontix browser), and that is remembered for 60 s per opened page so later calls
fail fast. The token never appears in a result,
an error or a log. `browserAuth` is a manifest field only; unlike `browserOrigins`
it is not needed in `package.json`.

A connector like this keeps its `healthcheck` empty (a page opened at every
server start would hold the start up), so "Test connection" would always say ok.
Give the session an optional `verify()` that makes one cheap, read-only call and
throws the tools' own error (`auth_required`, `not_supported`,
`upstream_unavailable`). Only `pontix check` runs it, after `healthcheck`; the
server never does. The check builds the same `context.browser` the server would,
and an `auth_required` from `verify` is what makes the panel open the Pontix
browser on the site. When the owner turns out to be signed out, the check leaves
that page open on the declared `origin`, so the panel focuses it instead of
loading the site a second time. If the Pontix browser already has a page on that
origin (the owner's, or one an earlier test left), the check reads from that page
as it is instead of opening another: it never loads, reloads, focuses or closes
it. With no token there it answers `auth_required` at once (a sign-in in
progress); with an expired one it renews on a temporary page of its own and
closes that page afterwards, pass or fail. So repeated
tests leave one tab, not one per test. A passing check closes the page it opened,
and the server always closes its own. A site that holds no token at all is given
4 s to write one in a check (`TOKEN_ABSENT_TIMEOUT_MS`); in the server, as for an
expired token, the wait is 15 s. The method is optional and other adapters are unaffected.

`page.fetch` also takes `responseType: "base64"` for a body that is not text (a
PDF): the result has `base64` and an empty `text`. Any body over 20 MiB, text or
base64, is refused with `upstream_changed`; the cap is enforced in the page.

### When the site shows a human check

Some sites show a CAPTCHA-style check (Cloudflare Turnstile, say) to the Pontix
browser because it is automated. Pontix does not solve it, click it or hide
that it is automated. What it allows is the **owner** passing it once, by hand,
in the Pontix browser. Declare it as data, next to `browserOrigins`:

```ts
browserOrigins: ["https://www.example.test", "https://api.example.test"],
humanCheck: { url: "https://www.example.test/challenge", cookie: "cf_clearance" },
```

`url` is where the owner is sent; it must be https and on one of the declared
`browserOrigins`, so `humanCheck` requires them. `cookie` is the name of the
cookie whose presence on that origin proves the check was passed. A connector
that declares `humanCheck` runs its pages in the browser's **default context**,
the window the owner sees, so the cookie they earn is the one your pages use. That
needs the compose `browser` service: with a locally started Chrome the connector
gets `not_supported`. When a call lands on the check (compare `page.url` with
what you asked for), close the page and throw `human_check_required`: it is not
transient, and retrying does not help until the owner has passed the check.
`validateHumanCheck` refuses a bad declaration before a session opens.

The panel takes it from there: the module's card shows a notice, and the owner's
**Confirm you're human** opens `humanCheck.url` in that browser, waits for a new
`cookie` value, closes the page and clears the notice. The adapter does nothing
for it, and the check may come back at any call: a page that lands on it, or an API
answer that is an HTML challenge instead of the JSON you expect, both mean
`human_check_required`. Known limit: the browser profile is memory-only, so a browser
container restart asks the owner again.

A connector with a `humanCheck` must have **no credentials and no
`browserLogin`**: the default context is one window shared by every such
connector, so it cannot keep two accounts' cookies apart, and the declaration is
refused otherwise. The panel shows the owner a **Confirm you're human** button
once a call fails with `human_check_required`, opens `url` in the Pontix
browser, and waits for `cookie` to appear. The owner ticks the box; Pontix never
does. The browser profile is memory-only, so a restart of the browser container
asks the owner again.

### When the service allows one connection per account

Some upstreams kill a session that is used from two connections at once:
Telegram's user API answers `AUTH_KEY_DUPLICATED` and invalidates it. Every MCP
client spawns its own `pontix serve`, and each opens its sessions at startup, so
without help two clients mean two connections.

Declare `exclusiveSession: true` on the adapter. Pontix then holds at most one
open session per account across every process on the machine; another process
reports the account as in use and takes over when the holder exits. You write
nothing for it, but know what it costs:

- **A reload closes before it opens.** When the account's credentials change,
  the old session is closed (calls in flight get a bounded wait) and only then
  is the new one opened. If the new login fails, the account is unavailable
  until a retry succeeds; it does not fall back to the old session.
- **Only one client has the account at a time**, unless the operator runs one
  shared `pontix serve --http`.
- **Close for real.** `close()` must end the upstream connection before it
  resolves, because the next session opens right after it.

Do not declare it for a service that merely rotates tokens: Wallapop rotates its
refresh token and still accepts the old one, and the lock would only take the
connector away from a second client for nothing.

### When a tool hands a file to the person

Adapters never touch the disk. To give the owner a file (an attachment, a
statement), save it through `context.files.save()` and put the returned link in
the tool result:

```ts
const stored = await context.files.save({
  name: "report.pdf",        // as the sender called it; sanitized, never a path
  mimeType: "application/pdf",
  bytes,                     // Uint8Array or AsyncIterable<Uint8Array>
  size,                      // optional: a known size over the cap is refused before reading
});
return { name: stored.name, size: stored.size, expiresAt: stored.expiresAt.toISOString(), url: stored.url };
```

- **You never get a path.** `StoredFile` carries an opaque `ref`, the cleaned
  display `name`, `mimeType`, `size`, `expiresAt` and `url`. The host decides where
  the bytes live; the connector has an area of its own and cannot name another's.
- **`url` is safe to return.** It carries no credential: the owner opens it in the
  panel, signed in. The model never receives the file, so say so in the
  description.
- **There is a size cap** (`PONTIX_FILES_MAX_BYTES`, 50 MiB by default) and a
  retention (`PONTIX_FILES_TTL_DAYS`, 7). Stream with an `AsyncIterable` rather
  than buffering, pass `size` when the service states it, and let the store
  enforce the cap; you do not know it.
- **Errors.** Nothing is kept on any of them.
  - `FileTooLargeError` (code `invalid_input`, names `PONTIX_FILES_MAX_BYTES`):
    the file is over the per-file cap.
  - `FileStoreFullError` (code `invalid_input`, names
    `PONTIX_FILES_MAX_TOTAL_BYTES`): the whole store is full even after expired
    files were removed. Retrying will not help until files expire.
  - `not_supported`: this process serves no files (`pontix check`,
    `pontix capture`).
  - `invalid_input`: the server is misconfigured, or the store cannot be prepared.
  - `upstream_unavailable`: no name could be allocated; trying again can succeed.

  Let them propagate, or map them like any other.
- A tool that stores a file is third-party data when the file came from other
  people: declare it (`thirdPartyData: ["names", "files"]`).

### When a tool needs a file from the owner

The owner can upload files from the panel's Files view into your connector's
area (a CV to read, a spreadsheet to edit). You read them back, read-only, with
`context.files.list()` and `context.files.open(ref)`:

```ts
const uploads = await context.files.list();           // oldest first
const cv = uploads.find((file) => file.name === "cv.pdf");
if (cv === undefined) throw new PontixError("invalid_input", "Upload cv.pdf in the panel's Files view first.");
const { file, bytes } = await context.files.open(cv.ref);
for await (const chunk of bytes) {
  // Uint8Array chunks, streamed from disk: do not collect a large file whole.
}
```

- **Only your own area.** `list()` returns the uploads the owner put in this
  connector's (and this account's) area and nothing else: not another
  connector's, and not what you saved yourself with `save()`. You cannot write,
  rename or delete an upload.
- **`UploadedFile`** carries an opaque `ref`, the cleaned `name`, `mimeType`
  (as the owner's browser said, so a hint, never proof), `size` and `uploadedAt`.
  There is no path, and no expiry: an upload stays until the owner deletes it, so
  a listing is the current state and can change between two calls.
- **Errors.**
  - `invalid_input` from `open(ref)`: no such upload in this area (a ref that is
    malformed, unknown, another area's, or deleted since you listed). List again
    rather than retrying the ref. It is also what a malformed
    `PONTIX_FILES_*` setting throws, from both calls, and what reading a file the
    owner deleted mid-stream throws.
  - `not_supported`: this process serves no files (`pontix check`,
    `pontix capture`).
- **Treat the content as the owner's, and the name as untrusted.** A tool that
  returns what it read to the model is returning the owner's own data: say so in
  its description. Do not use `name` as a path.

## 5. Define tools

- Name them `verb_noun`: `search_listings`, `get_availability`.
- Describe them for a model, not for a developer: say what the tool returns and
  when to use it. `description` is that one, and it stays in English — it is the
  contract, and every model and contributor should read the same words.
- Add `descriptions: { es: "…" }` for any language you can write, for the
  interfaces a person reads. A missing locale falls back to `description`, so
  this is never required — but a panel with translated headings and
  untranslated values reads broken. A translation cannot change what the tool
  promises, only how it is explained.
- Every input field gets a `.describe()`.
- Start with `readOnly: true`. Always.
- **Declare `thirdPartyData` when a tool can return anything about anyone but
  the operator**, naming the kinds: `["names", "levels"]`. The runtime leaves
  such a tool unregistered unless the operator allows that tool in the panel, which shows the
  kinds (a kind added later needs consent again), and `pontix inspect` reports them. Nothing can detect a missing
  declaration, which is why it is a rule rather than a feature — the same as
  `sourceKind`.
- **Never include the operator.** A result behind that gate must be about other
  people only. Filter on the identifier the credentials belong to — not on a
  name, since two people can share one.
- **Then ask for less.** If the question is "who am I playing with", read a name
  and a level, not the email, phone number and photographs the route also
  publishes. A separate tool for the sensitive half keeps the everyday question
  free of the decision: `list_upcoming_matches` says when and where and needs no
  opt-in; `list_match_players` says who and does.
- Set `cacheTtlMs` on anything that does not need to be fresh to the second.

## 6. Parse every response

Never return an upstream payload straight through. Define your own shape in
`shapes.ts` and parse into it. Two reasons: the model gets a small, stable
object instead of fifty irrelevant fields, and an upstream change fails loudly
at the boundary instead of quietly corrupting an answer downstream.

Two halves, split by how often they change.

**Your shapes go in `shapes.ts`, in code.** They are what your tools promise, so
they are not editable from a data file. Validate every mapped result against
them with Zod.

**Where each field is read from goes in `mappers.json`, as data.** This is the
half that breaks — a service renames `results` to `pedidos` on a Tuesday and
says nothing — and a fact about field names should be correctable without
releasing a package.

```json
{
  "order": {
    "kind": "object",
    "describe": "An order in the response",
    "fields": {
      "id": { "from": ["id", "order_id", "code"], "as": "text", "required": true },
      "totalEur": { "from": ["total", "amount"], "as": "money" },
      "itemCount": { "from": ["item_count", "lines"], "as": "count" }
    }
  },
  "orderPage": {
    "kind": "page",
    "describe": "The order history response",
    "rows": { "from": ["results", "pedidos"], "of": "order", "into": "orders" },
    "fields": { "hasMore": { "from": ["next"], "as": "present" } }
  }
}
```

Then in `shapes.ts` (or in the tool's own file, when only it uses the transform):

```ts
const MAPPERS = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "mappers.json"), "utf8"),
) as MapperSet;

export function toOrderPage(payload: unknown, page: number): OrderPage {
  return orderPage.parse(applyMapper(MAPPERS, "orderPage", payload, ADAPTER_ID, { page }));
}
```

Notes that matter:

- **`from` is a list of candidates, not one name.** These APIs are undocumented,
  so listing the plausible spellings means a rename you could have survived does
  not break you. One real call collapses each list to the name that hit.
- **`as` is a closed set** — `text`, `number`, `money`, `count`, `flag`, `present`. A
  definition cannot carry an expression, because an expression in a data file is
  a program, and a program that could arrive over the wire is a different
  project. `number` and `money` differ only on grouped values: `money` reads
  "1.234,56" as 1234.56, `number` refuses it, so a rating of 1.234 never becomes
  1234.
- **`in` descends, `or` falls back.** These APIs nest inconsistently — a venue
  arrives as `{ tenant: { name } }` on one route and as a flat `venue_name` on
  another:

  ```json
  "venue": {
    "in": [["tenant", "venue", "club"]],
    "from": ["tenant_name", "name"],
    "as": "text",
    "or": { "from": ["venue_name", "tenantName"], "as": "text" }
  }
  ```

  One list per level in `in`. The `or` rule is resolved against the **original**
  payload, not the container — that is the point: it is the flat spelling for
  when the nested container is the thing that is missing.
- **`required: true` makes a missing field drift**, reported with the keys the
  service actually sent and never the values: those payloads carry names,
  addresses and payment details.
- **Anything computed stays in code.** If `hasMore` is "the page came back full"
  rather than "a cursor was present", that is a calculation and belongs in
  `shapes.ts`. The line is *where a value comes from* versus *what we work out*.
- Add `mappers.json` to your package's `files`, or it will not ship.

Extend the format only when a real connector needs it — the same discipline that
produced it. `packages/core/src/mapper.ts` is the engine, and it is tested there.

## 7. Learn the real field names from one live call

Every candidate list starts as a guess. One real call against your own account
tells you which spelling is real:

```bash
pontix capture mercadona            # what hit, what did not
pontix capture mercadona --write    # collapse the lists to the names that hit
```

```
mercadona
  ok   get_customer
  customer
    id             <- customer_id   (of 3)
    firstName      <- given_name    (of 4)
    postalCode     —  nothing matched, tried: postal_code, postalCode, cp
  1 field(s) matched nothing: those need a look before --write.
```

**It records key names and never a value.** That is the design, not a courtesy:
this runs against a real account, where a response carries a name, an address
and payment details. Key names are all that is needed to collapse a list, so
they are all that is observed — the same rule the drift report follows.

Three other properties worth knowing:

- **Read-only tools only.** A run learning a response's shape must not change
  anything on the way, and there is no flag to make it.
- **Each tool is called exactly once**, and hard rate limited. The first time a
  real account is touched is not the moment to be impolite.
- **A field nothing matched keeps its whole list.** Collapsing it would replace
  a guess that may still be right with an empty one that cannot be.

Then replace the `.hypothesis` fixtures with real ones — see below.

## 8. Test against fixtures

Record real request/response pairs under `src/__fixtures__/` and test the
mappers against them. Do not write tests that hit the live service — they are
slow, flaky, and rude to the upstream.

## 9. Document it

Ship a `README.md` with the status, the source kind, the credential table, and
the tool table. See `adapters/wallapop/README.md`.

## 10. Release it

Releases are cut by release-please, not by hand. A new adapter is not picked up
until it is registered in two files. The adapter contract test
(`packages/cli/src/adapter-contract.test.ts`) fails a publishable adapter that
is missing from either, or whose manifest version differs from its
`package.json`:

- `release-please-config.json`: an entry under `packages`, such as
  `"adapters/<service>": { "component": "@pontix/adapter-<service>" }`.
- `.release-please-manifest.json`: the version it starts from, such as
  `"adapters/<service>": "0.1.0"`. Never `0.0.x`, where a caret range pins
  exactly.

The first publish also needs the maintainer to run `pnpm release:trust`, because
npm only lets a package that already exists trust the release workflow. That, the
approval of the `npm-release` run and the rest of the flow are in
[docs/releasing.md](releasing.md); do not repeat them here.

The pull request title becomes the squash-merge commit that release-please
reads, so it must be a Conventional Commit, for example
`feat(<service>): add the <service> connector`. The `pr-title` workflow fails
anything else; see [Writing the PR title](../CONTRIBUTING.md#writing-the-pr-title).

## Checklist

- [ ] `sourceKind` is honest
- [ ] `category` set, and `country` set only if the service is national
- [ ] `package.json` carries `pontix: { displayName, category, icon, descriptions }`; the first two match the manifest, `icon` is a verified raster https URL on the service's own domain, and `descriptions` has one short sentence each in `en` and `es`
- [ ] No `dependencies`; `peerDependencies` holds `@pontix/core` alone (`workspace:^`), and `devDependencies` repeats it so the build resolves it
- [ ] Every import is from `@pontix/core/adapter`, never the package root
- [ ] Every credential declared, none read directly from `process.env`
- [ ] One file per tool under `src/tools/`, and `src/index.ts` is the manifest alone
- [ ] Any token-issuing login goes through `AuthFlow`/`AuthSession`, never hand-rolled
- [ ] The login response is read through `mappers.json` like every other
      response, with its required fields marked and re-checked in code
- [ ] A static API key may go straight into `defaultHeaders` — nothing expires
- [ ] Every tool `readOnly: true`
- [ ] Every response parsed into a schema you own, in code
- [ ] Field resolution in `mappers.json`, and `mappers.json` in `files`
- [ ] `pontix capture <module>` run against a real account, candidate lists collapsed
- [ ] `verifiedAt` set to that run's date — and **only** if it happened
- [ ] Listed in `docs/connectors.md`, with what it returns and what needs an opt-in
- [ ] Nothing computed inside a mapper definition
- [ ] Fixtures committed, mappers tested
- [ ] No live-service calls in tests
- [ ] README with status, credentials and tools
- [ ] `ADAPTER_ID` and the package name match the directory, and credential `env` names carry `<service>` (the contract test checks the first two)
- [ ] Entries in `release-please-config.json` and `.release-please-manifest.json`, at the package's version (the contract test checks it)
- [ ] PR title is a Conventional Commit (`feat(<service>): ...`)
