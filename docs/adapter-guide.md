# Writing an adapter

## 1. Check the source, in this order

Always take the most stable option available:

1. **Official API** — documented, versioned, with terms you can read.
2. **Authorized export or integration** — data export, partner feed, webhook.
3. **Private API** — the endpoints the service's own web or mobile client uses.
4. **Browser automation** — last resort, slow and brittle.

Whatever you land on goes in `sourceKind`. Do not label a private API as
official; that number is what tells a user how much to trust the connector.

## 2. Scaffold

```bash
cp -r adapters/_template adapters/<service>
```

Rename the package to `@conduit/adapter-<service>` and replace every `EXAMPLE`
marker.

## 3. Declare credentials

Every field goes in `credentials.fields` with an explicit `env` name of the
form `CONDUIT_<SERVICE>_<FIELD>`. Read them only from `context.credentials`.
Mark anything sensitive `secret: true` so it is redacted.

Never read `process.env` directly, never write a credential to disk, never log one.

## 4. Declare how you authenticate

If the service needs credentials, implement `AuthFlow` and hand the resulting
`AuthSession` to your `HttpClient` as `auth`. You then never think about tokens
again: every request carries fresh headers, and a rejected one is recovered
once before the failure reaches your tool.

```ts
const auth = new AuthSession<Token>(
  {
    async login(ctx) {
      const body = await loginClient.requestJson<LoginResponse>("/auth/tokens/", {
        method: "POST",
        body: { username: ctx.credentials["email"], password: ctx.credentials["password"] },
      });
      // Return `expiresAt` when the service publishes one — it buys proactive
      // renewal instead of a request that fails first.
      return { token: { access: body.access_token } };
    },
    authorize: (token) => bearer(token.access),
  },
  context,
  ADAPTER_ID,
);
```

Add `renew` only if the service offers something cheaper than a full login.
Do not implement expiry tracking, retry-on-401, or a re-login mutex yourself —
core already does all three, and doing it per adapter is how one connector ends
up hammering a login endpoint.

## 5. Define tools

- Name them `verb_noun`: `search_listings`, `get_availability`.
- Describe them for a model, not for a developer: say what the tool returns and
  when to use it.
- Every input field gets a `.describe()`.
- Start with `readOnly: true`. Always.
- Set `cacheTtlMs` on anything that does not need to be fresh to the second.

## 6. Parse every response

Never return an upstream payload straight through. Define your own shape in
`schema.ts` and parse into it. Two reasons: the model gets a small, stable
object instead of fifty irrelevant fields, and an upstream change fails loudly
at the boundary instead of quietly corrupting an answer downstream.

## 7. Test against fixtures

Record real request/response pairs under `src/__fixtures__/` and test the
mappers against them. Do not write tests that hit the live service — they are
slow, flaky, and rude to the upstream.

## 8. Document it

Ship a `README.md` with the status, the source kind, the credential table, and
the tool table. See `adapters/wallapop/README.md`.

## Checklist

- [ ] `sourceKind` is honest
- [ ] Every credential declared, none read directly from `process.env`
- [ ] Any token-issuing login goes through `AuthFlow`/`AuthSession`, never hand-rolled
- [ ] A static API key may go straight into `defaultHeaders` — nothing expires
- [ ] Every tool `readOnly: true`
- [ ] Every response parsed into a schema you own
- [ ] Fixtures committed, mappers tested
- [ ] No live-service calls in tests
- [ ] README with status, credentials and tools
