# Scope and limits

> **Not affiliated.** This project is not affiliated with, associated with,
> authorised by, endorsed by, or in any way officially connected to any of the
> services it connects to. Service names and marks belong to their respective
> owners and are used here only to say which service a connector talks to.

This project exists so that a person can reach **their own data and public
listings**, from their own machine, with their own credentials. Most of the
services it connects to never shipped an API, which is where the legal questions
below bite hardest; a few publish one, and the same line applies to them. It is
drawn deliberately.

## What this project is for

- Read access, on your own account.
- Public data you could see in a browser anyway.
- One user, one machine, low request volume.

## What this project is not for

- Bulk collection or mirroring of a service's catalog.
- Redistributing or reselling scraped data.
- Sharing or pooling credentials between users.
- Working around access controls or paywalls.
- Defeating bot protection: forging or generating anti-bot tokens,
  reverse-engineering a protection's sensors or scripts, replaying tokens or
  cookies a browser minted from a plain HTTP client, spoofing a browser
  fingerprint or using stealth plugins, solving CAPTCHAs on your behalf, or
  logging in for you.
- Creating, modifying, or deleting anything on your behalf without explicit
  opt-in (`--allow-writes`, off by default). Each write tool (for example
  `gcal_create_event` or `mercadona_add_to_cart`) can be granted by itself, by
  its module, or along with every other write tool. No tool places an order or
  makes a payment.

A connector may run its data calls inside a real browser (the `browser`
Chromium of the compose file, or a local Chrome) that loads the site and runs its
JavaScript genuinely, limited to the origins the connector declares, for your own
low-volume use. That is a browser doing what a browser does, not a way around a
protection. The account and IP risk is yours, and the site's terms may forbid
automated access even so; read them before you connect.

Some sites also show that browser a human check (Cloudflare's "Verify you are
human", say). **You** may pass it yourself, once, in the Pontix browser, the same
way you would sign in: the panel opens the site's check page in that browser and
you tick the box. Pontix never clicks it, solves it, hides that the browser is
automated, spoofs a fingerprint or replays a token elsewhere. The connector's
data calls then run in that same browser, with the cookie your pass earned, and
nowhere else. When the check comes back, the connector stops with
`human_check_required` and the panel asks you again; it never tries to get past
it. The same risk applies: the site's terms may forbid automated access, and the
account and IP risk is yours.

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
allows that tool in the control panel (consent covers the kinds it declares now,
so a new kind needs consent again) or passes `--allow-third-party-data`, which
allows every tool. `pontix inspect` reports the declaration and
the control panel shows it beside the tool, with the kinds named, because "this
returns personal data" is not something anybody can weigh and "names and phone
numbers" is.

Three rules follow for a contributor, and nothing can detect a breach of any of
them:

- **The operator is never third-party data.** Whoever is holding the credentials
  must not appear in a result that sits behind this gate. A padel roster arrives
  with all four players in it and the account holder is one of them; returning
  them puts somebody's own name behind an opt-in that exists to protect other
  people, and makes the tool's description false. Match on the identifier the
  login returned, not on a name — two people can share a name, and dropping
  somebody by coincidence is worse than one row too many.

- **Declare it.** Honestly, as with `sourceKind`. A missing declaration is a
  tool that quietly sends somebody else's details to a model provider.
- **Ask for less.** A Playtomic match publishes each player's email, phone
  number, rating and photographs; the connector reads a name and a level,
  because that is what "who am I playing with" needs. Every field beyond the
  question is a third party's detail handed somewhere it did not need to go.
- **Keep the everyday question free of the decision.** "Do I play today" and
  "who with" are different questions, and only the second one carries anybody
  else's name. Two tools, so asking the first costs nothing: a single tool
  answering both would put the whole connector behind an opt-in.

**Files written by others.** A connector can fetch one file somebody sent you
(`telegram_download_media` stores the attachment of a single message). It is kept
on the owner's own server only, in that connector's area, and deleted after
`PONTIX_FILES_TTL_DAYS` (7 days by default). It is fetched only on an explicit
request for that message, never in bulk, and the tool is third-party data like
the rest: unregistered until the operator allows it, with `files` named among its
kinds. The model gets a link the owner opens in the panel, not the file.

**Files you give a connector.** The panel's Files view lets you upload a file
(a CV, say) for one connector to read. It is stored on your own server only, in
that connector's area, and is never deleted by the retention, because you put
it there: it stays until you delete it. Only the connector you chose can read
it, and only when one of its tools does; nothing is sent anywhere by uploading.
What a tool then does with the content (return it to your AI client, send it to
the service) is that tool's own behaviour, which its description states. A file
of yours may hold other people's data (a CV lists referees); that is yours to
judge, as with any file you hand to a tool you run.

One more thing worth knowing rather than assuming. Browsing the rosters of a
club's open matches is strangers, where your own booked match is people you
know. Legally it is the same data and the same gate; practically it is closer to
collection, and the rate limiter is what keeps it to reading a page rather than
sweeping a venue. Do not build a tool that pages through everything.

**Diagnostics carry shapes, not contents.** When a response stops matching its
mapper, Pontix reports the *keys* the service sent and never the values,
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

If a service ships an official API, the adapter should migrate to it — and a
connector for a service that already ships one starts there. `gcal` is the first:
it declares `official_api`, so Google's terms for its API are the ones that
apply, rather than a private endpoint's. That does not remove the limits above.
A write is a different act from a read, and what an event contains is still
handed to your model provider.

## Takedown

If you represent a service and want a connector removed, open an issue in this
repository titled `takedown: <service>`, or write to the address on the
maintainer's GitHub profile. No lawyer needs to be involved and no argument will
be made: **it gets removed**, and the removal is recorded in the changelog.
