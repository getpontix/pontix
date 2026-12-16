# REST API

Pontix serves the same tools over plain HTTP, next to MCP, on the same port (7800). It is for scripts, automations and anything that does not speak MCP. It goes through the same engine as MCP: the same rate limits, cache, activity record and audit log, and the same permissions. Nothing here opens what the control panel closed.

What is there:

| Route | |
| --- | --- |
| `GET /api/v1/tools` | The tools your token can use |
| `GET /api/v1/tools/{name}` | One tool, with its input schema |
| `POST /api/v1/tools/{name}` | Call it. The body is the tool's input as a JSON object |
| `GET /api/v1/openapi.json` | An OpenAPI 3.1 document of those tools |
| `GET /api/v1/files/{area}/{ref}` | A file a tool stored |

Names are the ones MCP clients see: `<module>_<tool>`, such as `fuel_search_stations`. External MCP servers are modules too, so their tools are here as well.

## Create a token

In the panel: **Connect**, under the MCP details, has an **API access** section. It shows the address of the API, your tokens (name, what each reaches in words, read only or can change data, created, expires, Revoke) and **Create token**. The form starts with nothing chosen: pick a name, whether the token reaches everything or only some connectors (and, for each, only some tools or accounts), whether it may write (off by default) and when it expires (90 days by default, or never). A summary in words comes before the token is made. The secret is shown once, with a copy button and an example call; it is dropped from the page when you press Done. Revoking asks first and takes effect on the next request. Activity shows which token made each REST call (its name while it exists, its id after it was revoked).

The panel and the command change the same file, so a token made in one appears in the other. Only connectors and MCP servers that are switched on are offered. When the file cannot be read the panel says so and changes nothing; if another process holds the file lock it answers "try again" after a moment (the panel waits much less than the command, which waits up to 5 seconds, so it never freezes).

The API has its own tokens. The MCP token (`PONTIX_HTTP_TOKEN`) is not accepted here, and an API token is not accepted on `/mcp`, `/sse` or `/messages`. With no API token, every request to `/api/v1` is a 401, also on loopback.

The same from a terminal:

```bash
TOKEN=$(pontix tokens create --name "home automation" --module fuel --expires 90d)
```

The secret is printed once, on its own line, and everything else goes to stderr. Only its hash is kept, so a lost token cannot be shown again: revoke it and make another.

```bash
pontix tokens list                 # id, name, scope, dates; never the secret
pontix tokens revoke <id>          # stops working on the next request
```

Tokens live in `api-tokens.json`, beside `panel.json` (or where `PONTIX_API_TOKENS_FILE` says). The server reads the file again when it changes, so a token made or revoked applies at once, without a restart. If the file cannot be read, no token is valid, and nothing overwrites it. An entry in the file that is not understood is ignored, so no token is valid for it, and `pontix tokens list` names it on stderr; it is kept as it is when the file is rewritten.

The CLI and the panel can change the file at the same time, so a change holds a lock file (`api-tokens.json.lock`, beside it) while it reads and writes. It waits up to 5 seconds for another process; if it still cannot get the lock it stops with an error and changes nothing. A lock left by a process that is gone, or older than 30 seconds, is taken over. If a change keeps failing and nothing is running, delete that file.

| Flag | Meaning |
| --- | --- |
| `--name` | A label for you. Required |
| `--module <id>` | Reach only this module. Repeat it for several. Without it, every module |
| `--tool <name>` | Only these tools of the one `--module`. The module's own name, `search_stations`, not `fuel_search_stations` |
| `--account <name>` | Only these accounts of the one `--module`. `@primary` is the primary account, whatever it is called |
| `--write` | Allow tools that change things. Off unless asked for |
| `--expires 30d` | Hours, days or weeks: `12h`, `30d`, `2w`. Without it, never |

`--tool` and `--account` narrow one module, so they need exactly one `--module`. For several modules with different limits, make one token each.

The command refuses what it does not understand before it makes anything: an unknown option (`--expire`), a stray argument, and the `--flag=value` form (write `--expires 30d`). A typo cannot give a wider token or one that never expires.

## What a scope does

A scope only ever narrows. The operator's rules still decide first: a tool the panel blocked, a write nobody granted, third-party data nobody consented to all stay refused whatever the token says.

- **Modules and tools.** A tool outside the scope is not listed, and a call to it, or to a name that does not exist, answers the same 404.
- **Accounts.** A token limited to some accounts sees only those in the list and in the schema text. An account outside the limit, one that does not exist and the primary when it is left out all give the same 403, which does not repeat the name: a token cannot learn what accounts exist.
- **Writes.** A tool that changes things is listed but refused with a 403 (`token_scope`) unless the token was made with `--write`.
- **External MCP servers** have no accounts, so a token limited by account cannot see them.

## List and call

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7800/api/v1/tools
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7800/api/v1/tools/fuel_search_stations

curl -s -X POST http://127.0.0.1:7800/api/v1/tools/fuel_search_stations \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"province": "Madrid", "product": "Gasolina 95 E5"}'
```

A call answers 200:

```json
{ "data": { }, "account": "principal", "cached": false }
```

`data` is what the tool returned, `account` the account that answered (absent for an external server's tool), `cached` whether nothing went upstream. To use another account, add `"account": "work"` to the body, as MCP does.

The body must be `application/json` (415 otherwise), at most 1 MiB (413), and valid JSON (400). An empty body means no arguments, and so does a POST with no body and no `Content-Type` at all; a body of another type, or with no type, is a 415. A chunked body over the limit gets the 413 as well: the rest of it is read and dropped for a moment (up to 1 MiB more) before the connection is closed. Every response is `Cache-Control: no-store`. There are no CORS headers: this API is for programs, not for pages in a browser.

## Downloads

A tool that stores a file (the Telegram attachment, an invoice PDF) puts a link to the panel in its result, which needs the owner signed in to the panel. A REST call also gets the same file's area and ref, beside `data`:

```json
{
  "data": { "name": "photo.jpg", "mimeType": "image/jpeg", "size": 48213, "expiresAt": "...", "url": "http://.../files/telegram/3f9c..." },
  "account": "principal",
  "cached": false,
  "files": [
    { "area": "telegram", "ref": "3f9c...", "name": "photo.jpg", "mimeType": "image/jpeg", "size": 48213,
      "expiresAt": "...", "path": "/api/v1/files/telegram/3f9c..." }
  ]
}
```

That is exactly what `telegram_download_media` gives through REST: its own four-field-plus-`url` result as `data` and the one file in `files`. Then:

```bash
curl -s -H "Authorization: Bearer $TOKEN" -o photo.jpg http://127.0.0.1:7800/api/v1/files/telegram/3f9c...
```

The file is served as the panel serves it: always an attachment, as `application/octet-stream`, with a policy that allows nothing to run. Files expire after the retention (7 days by default). A file the owner uploaded in the panel is not available here.

Who may fetch a file follows the scope. The area names the module (`telegram`) and the account (`telegram@work`; the primary has none), and each file records the tool that saved it.

- A token whose scope reaches the module with no limits fetches its files.
- A token limited to accounts gets only the files of those accounts.
- A token limited to tools gets only the files those tools saved. Files saved before the tool was recorded are not given to such a token: it fails closed.

A file that is missing, expired, not yours to fetch or named wrongly is the same plain 404, and so is a malformed percent escape. The area may be written encoded (`telegram%40work`) or as is (`telegram@work`).

A call that stores a file is not cached, even for a tool that is normally cached, so that every call returns the references to the file it stored. The tool is a name, so a file saved under an account that was renamed later keeps the old name in its area: a scope written with the new name does not match it.

## OpenAPI

`GET /api/v1/openapi.json` returns an OpenAPI 3.1 document with one `POST` operation per tool, the tool's input schema as the request body, tags by module, the response envelope, the errors, the bearer scheme and the files route. It lists only what the token that asked can use, so each token has a document of its own. Point a client generator or an API tool at it with the same `Authorization` header.

An external MCP server's schema is whatever that server wrote. Definitions, self references and older draft keywords are rewritten so the document stays valid, and `$schema` and `$id` are dropped.

## Errors

A failure is `{ "error": { "code", "message", "reason?", "retryAfterMs?" } }`. The `code` is the same one MCP shows in brackets.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_input`, `bad_request` | The input does not fit the tool, or the body is not JSON |
| 401 | `unauthorized` | No token, or one that is wrong, revoked or expired. `WWW-Authenticate: Bearer` |
| 403 | `not_supported` with a `reason` | Refused: `blocked` and `writes` and `third_party_data` and `needs_consent` (the operator's rules), `token_scope` (this token's scope or its lack of write access). Also `forbidden` for a Host or Origin that is not allowed |
| 404 | `not_found` | No such route, tool or file, or not one this token can see |
| 405 | `method_not_allowed` | With an `Allow` header |
| 409 | `auth_required`, `human_check_required` | The owner has to sign in again, or pass a human check in the panel. Retrying does not help |
| 413, 415 | `payload_too_large`, `unsupported_media_type` | |
| 429 | `rate_limited` | The module's request limit. `Retry-After` in seconds |
| 500 | `internal_error` | The tool failed unexpectedly. The message is generic; the log has the detail |
| 501 | `not_supported` | The connector cannot do this |
| 502 | `auth_failed`, `upstream_changed`, `outcome_unknown` | The service refused the credentials, answered with something unusable, or may or may not have acted |
| 503 | `upstream_unavailable` | The service or the account is down |

**`outcome_unknown` means do not retry.** The request was sent once and not repeated, because repeating it was not safe: the service may have done it. Look at its state first.

A call waits for a module's request limit as MCP does, but at most about 10 seconds from the start of the call: it is a deadline for the first request to go, not waiting added up. Past that it answers 429 without running, and without using a slot it did not need. MCP's wait is unchanged. That limit on the wait is only for the first request: once a call has sent something it is left to finish, so a 429 of this kind always means nothing was sent.

## Behind a proxy

The panel and the server are two programs on two ports, and the panel also answers paths that start with `/api/` (its own). With one public name for both, the proxy has to send `/api/v1` to the server (port 7800) and everything else to the panel, with the more specific rule first. In Traefik terms, in general:

```yaml
# Router A (more specific, higher priority): the REST API and MCP go to the server.
rule: Host(`pontix.example.org`) && (PathPrefix(`/api/v1`) || PathPrefix(`/mcp`))
service: pontix-server   # port 7800
# Router B: everything else is the panel.
rule: Host(`pontix.example.org`)
service: pontix-panel    # the panel's port
```

The address the panel shows for the API is the origin of `PONTIX_MCP_PUBLIC_URL` plus `/api/v1`. Without that variable it shows `http://127.0.0.1:7800/api/v1`, which is where `pontix serve --http` listens by default.

Set `PONTIX_HTTP_ALLOWED_HOSTS` to the name clients use, as for MCP: the REST routes check the same list on their own, and refuse any other `Host`. A request that carries an `Origin` header is refused unless its host is on that list, which is what stops a web page from using a token it has no business holding.

A token is a bearer credential, so use HTTPS between the client and the proxy, and keep tokens out of URLs: a token in the query string is not read, and would end up in logs. Give each token the least it needs, an expiry, and revoke it when it is no longer used. Failed attempts are not throttled: the secret is 256 random bits, so guessing is not the risk, but a proxy that rate limits is a good idea anyway.

`pontix serve --http` on a host that is not loopback still refuses to start without `PONTIX_HTTP_TOKEN`, even if you only mean to use the REST API. That token protects `/mcp`; the REST routes never accept it.
