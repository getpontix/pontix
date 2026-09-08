# Scope and limits

> **Not affiliated.** This project is not affiliated with, associated with,
> authorised by, endorsed by, or in any way officially connected to any of the
> services it connects to. Service names and marks belong to their respective
> owners and are used here only to say which service a connector talks to.

This project exists so that a person can reach **their own data and public
listings** on services that never shipped an API, from their own machine, with
their own credentials. That is the line, and it is drawn deliberately.

## What this project is for

- Read access, on your own account.
- Public data you could see in a browser anyway.
- One user, one machine, low request volume.

## What this project is not for

- Bulk collection or mirroring of a service's catalog.
- Redistributing or reselling scraped data.
- Sharing or pooling credentials between users.
- Working around access controls, paywalls, or bot protection.
- Creating, modifying, or deleting anything on your behalf without explicit
  opt-in (`--allow-writes`, off by default).

## Personal use is the line, and it is a legal line

"One user, one machine" is not a style preference. Under the GDPR, processing
carried out by a natural person "in the course of a purely personal or household
activity" falls outside the regulation entirely (Article 2(2)(c)). Reading your
own order history on your own machine sits inside that exemption.

Using this software for professional, organisational or commercial purposes
takes you **outside** it. You then become a data controller, with everything
that follows: a lawful basis, transparency, retention, and the obligations that
come with transferring personal data outside the EU. The exemption is also read
narrowly by the courts, and sharing or publishing what you retrieve breaks it.

That change is yours to make and yours to answer for. This project is built for
the first case.

## Some connectors return other people's data

A connector reaches whatever the service shows you, and that is not always only
about you:

- An order history is your data.
- A list of matches carries **other players' names**.
- A marketplace listing carries a **seller's name, photos and location**.

Two consequences worth stating plainly.

**It leaves your machine.** This is an MCP server: what a tool returns is handed
to whichever model client asked for it, which for most users means a third-party
provider, often outside the EU. Enable the connectors you need and ask for what
you need — the request you do not make is the data you do not send.

**So it is declared, and off by default.** A tool that can return anything about
anyone but you says so in its own definition — `thirdPartyData: ["names",
"levels"]` — and the runtime leaves it **unregistered** unless the operator
passes `--allow-third-party-data`. `conduit inspect` reports the declaration and
the control panel shows it beside the tool, with the kinds named, because "this
returns personal data" is not something anybody can weigh and "names and phone
numbers" is.

Two rules follow for a contributor, and nothing can detect a breach of either:

- **Declare it.** Honestly, as with `sourceKind`. A missing declaration is a
  tool that quietly sends somebody else's details to a model provider.
- **Ask for less.** A Playtomic match publishes each player's email, phone
  number, rating and photographs; the connector reads a name and a level,
  because that is what "who am I playing with" needs. Every field beyond the
  question is a third party's detail handed somewhere it did not need to go.

**Diagnostics carry shapes, not contents.** When a response stops matching its
mapper, conduit reports the *keys* the service sent and never the values,
because those payloads carry names, addresses and payment details. An upstream
failure is recorded as a status code and the request path.

Two limits worth knowing rather than assuming. A request path can contain your
own account identifier, so the status file is your data and is written `0600`.
And an unrecognised error is recorded as a fixed sentence, never as the
exception's own message, because that is where a library leaks a payload.

## What contributors must do

- Declare `sourceKind` honestly.
- Keep the default rate limit low.
- Identify the client truthfully in request headers; do not impersonate an
  official app to evade detection.
- Link the service's terms in the adapter README, and **say what they say** about
  automated access. A link is work handed to the user; one sentence telling them
  whether the terms prohibit this is what lets them decide.
- Say which personal data other than the user's own a connector can return.

## What users must understand

Using a private API may breach a service's terms of use, and terms vary by
service and jurisdiction. You are responsible for your own use of this
software. Adapters marked `private_api` or `browser_automation` can break at
any time, and a break is expected, not a defect in the design.

If a service ships an official API, the adapter should migrate to it.

## Takedown

If you represent a service and want a connector removed, open an issue in this
repository titled `takedown: <service>`, or write to the address on the
maintainer's GitHub profile. No lawyer needs to be involved and no argument will
be made: **it gets removed**, and the removal is recorded in the changelog.
