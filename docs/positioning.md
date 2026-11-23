# What Pontix is, and what it is not

## It is a server, not a gateway

The question people ask first is how Pontix relates to an MCP hub or gateway —
[MCPHub](https://github.com/samanhappy/mcphub), MetaMCP, and the others.

They are not the same layer, and they are not competitors:

- **A gateway aggregates MCP servers it does not own.** It routes, authenticates,
  groups, and reports on them. What travels through it is opaque by design.
- **Pontix is one MCP server** that happens to hold many connectors, and it owns
  every one of them end to end: the auth flow, the rate limit, and the mapper
  that turns a response into a result.

You can run Pontix **behind** a gateway. That is the normal arrangement, and
nothing here argues against it.

## What ownership buys, and a proxy cannot have

None of this is about maturity. It is about what you can know from where you
stand. A gateway forwards bytes; it never parses a payload against a schema,
so four things are structurally out of its reach.

### 1. Knowing the service changed shape

This is the failure mode of an undocumented API, and it is invisible from
outside.

A supermarket renames `results` to `pedidos` on a Tuesday. Nothing announces it.
The request still succeeds — **HTTP 200**, normal latency, normal size. A gateway
sees a healthy call. The tool returns nothing useful, and the only signal that
reaches anyone is a model saying it could not find the orders.

Pontix owns the mapper, so it can say what actually arrived:

```
error  mercadona_list_orders  [upstream_changed]
  Keys received: count, pedidos, pagina
```

That line is the fix. Not "the connector is broken" — the three keys the service
sent, which is what you change the mapper to. There is no way to produce it
without parsing the payload, and no gateway parses the payload.

### 2. Recovering a session instead of reporting a failure

A gateway forwards a 401. Pontix owns the auth lifecycle: everyone waiting on a
dead token joins one recovery rather than stampeding the login endpoint; a token
that publishes an expiry is renewed before it dies; one that does not is
recovered on rejection; and when only a human can fix it, the module latches into
`auth_required` and stops asking.

Most of these services have no OAuth. There is no token endpoint to delegate to
and no refresh contract to rely on. Somebody has to own that lifecycle, and a
proxy cannot. Google Calendar does have one, and Pontix still owns it: a
gateway forwards a rejected token, where Pontix exchanges the refresh token
before the access token dies and, when Google refuses it, says why.

### 3. Owing politeness to a service that never agreed to be called

A gateway rate-limits **its clients** — protecting itself. Pontix models what is
owed **upstream**: a per-connector budget, low by default, because these services
never agreed to be called by anything but their own app.

That is not a performance setting. It is the difference between a tool that stays
usable and one that gets an IP banned.

### 4. Holding credentials for a service with no token flow

An MCP server usually takes an API key. These take an email and a password,
because that is all the service has.

Pontix resolves them once at startup and then **deletes them from the
environment**, so an adapter cannot read a credential it did not declare. The
control panel reports whether a variable is set and never its value, and the
diagnostics record response *keys* and never contents.

## Where a gateway is better, and it is not close

Written down so nobody has to discover it after choosing:

| | Gateway | Pontix |
| --- | --- | --- |
| Proxy any MCP server that exists | ✅ | ❌ — only its own connectors |
| Change configuration without a restart | ✅ | ⚠️ — switching an installed connector on or off and changing a password apply live; installing or updating a connector, and flags such as `--allow-writes`, need a restart |
| Semantic routing across hundreds of tools | ✅ | ❌ |
| Multi-user, groups, per-server sharing | ✅ | ❌ — one operator |
| Install a community server from a dashboard | ✅ | ❌ — `pnpm add` |

If what you need is to put twelve existing MCP servers behind one endpoint, a
gateway is the right tool and Pontix is not. **Use both.**

## What is actually scarce

A gateway can proxy a thousand MCP servers. None of them is a supermarket.

Not because nobody thought of it, but because building one means owning an auth
flow with no OAuth, a mapper against a shape nobody documented, and the
maintenance when that shape moves. Most people write the first version, ship it,
and abandon it at the first silent break.

So the scarce thing here is not technology. It is **a connector that still works
next month** — and that is a maintenance problem, which is exactly what the drift
report exists to solve. The two compound: drift reporting makes connectors
maintainable, and maintainable connectors are the only thing that makes a
catalogue of them worth having.

That is the whole thesis. Everything else in this repository is in service of it.
