# Roadmap

Where the tool engine goes next. It says what is planned and in what order, not
when. The engine itself is described in
[architecture](architecture.md#the-tool-engine); MCP and REST are the ways into it
today, and the steps below that are not marked built are planned.

1. **Granular permissions** (built): allow or deny by connector, account and tool, for reads, writes and third-party data. The `permissions` key of `panel.json` is read and enforced live by the engine, and each connector's page in the panel edits it (blocks, and write grants after a confirmation).
2. **Engine catalogue across modules** (built): one list of tools over every module, external MCP servers included, with each tool's input as JSON Schema and one way to call it.
3. **REST** (built, [guide](rest-api.md)): list tools and call them over HTTP on the hub's port, errors as status codes, tokens with a scope (modules, tools, accounts, writes), downloads of stored files, and an OpenAPI document generated per token. Tokens are made with `pontix tokens`. Next: creating, listing and revoking them in the panel.
4. **CLI** (planned): `pontix tools` and `pontix call`, against a local setup or a running server.
5. **SDK** (planned, later): the same calls from code.
6. **Site and README** (planned): present Pontix as an integration platform rather than only an MCP server.

REST and the CLI start only after the MCP runtime has been shown unchanged on the
engine, and they go through the same permission policy as MCP.
