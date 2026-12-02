# Security policy

Pontix stores credentials for people's own accounts and hands account data to an
AI client. A flaw here can expose the accounts and data of everyone who runs it.
Please report it privately.

## Reporting a vulnerability

Use GitHub's private reporting: **Security → Report a vulnerability** on
[getpontix/pontix](https://github.com/getpontix/pontix/security/advisories/new).
The report stays private between you and the repository's maintainers until an
advisory is published.

Do not open a public issue, pull request or discussion for a vulnerability.

Please include:

- what an attacker can do, and what they need first (another user account on
  the same machine, a malicious adapter, a crafted upstream response, a page
  open in the same browser);
- the affected package and version (`@pontix/cli`, `@pontix/core`, an adapter…);
- steps or a proof of concept. Do not include real credentials, tokens or
  anyone's account data: use your own test account, or redact.

You will get an acknowledgement within 7 days. A fix and an advisory follow once
the issue is confirmed. You are credited unless you prefer not to be.

## Supported versions

Only the latest published version of each `@pontix/*` package receives fixes.
Older versions are not patched; upgrade to get a fix.

## In scope

- Credential storage: the encrypted store, its key file, and credential values
  reaching logs, error messages, status files or tool output.
- The panel: authentication, CSRF, and anything a web page can make it do.
- The runtime's gates: a write-capable tool, or a tool that returns other
  people's data, being served without the operator's opt-in.
- Isolation between adapters, and between an adapter and the host.
- The release pipeline and the published packages.

## Out of scope

- An upstream service's own security. Report that to the service.
- An adapter breaking because its service changed its responses. That is a
  normal bug: open an issue.
- Attacks that need control of the operator's own user account already. Another
  account on the same machine reading the operator's data is in scope.
