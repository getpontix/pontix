# conduit panel

The local control panel. It decides which connectors `conduit serve` runs, and
reports what the last run did — including the one failure that matters for
undocumented APIs: a response whose shape drifted away from its mapper.

It holds no credential. Values live in the environment file `conduit serve`
reads; the panel only ever reports whether a variable is **set**.

## Running it

```sh
CONDUIT_PANEL_PASSPHRASE='at-least-twelve-characters' conduit-panel
# → http://127.0.0.1:7801
```

Sessions survive a restart, so rebuilding the panel does not sign you out. To
sign every session out, delete the key file beside the config
(`panel.json.key`).

### Working on the panel

A login on every rebuild is what makes people disable authentication badly, so
there is a supported way to skip it:

```sh
CONDUIT_PANEL_NO_AUTH=true conduit-panel
```

This **only works bound to loopback**. On any other address the panel refuses to
start and exits non-zero, because an open panel decides which connectors run and
reports which credentials are set. That refusal is deliberate: it stops a
convenience meant for a rebuild loop from becoming the deployed configuration.

## Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `CONDUIT_PANEL_PASSPHRASE` | — | Required unless `CONDUIT_PANEL_NO_AUTH=true`. At least 12 characters, trimmed. |
| `CONDUIT_PANEL_NO_AUTH` | `false` | `true` serves with no front door. Loopback only. |
| `CONDUIT_PANEL_HOST` | `127.0.0.1` | A container must bind `0.0.0.0` to be reachable. |
| `CONDUIT_PANEL_PORT` | `7801` | |
| `CONDUIT_PANEL_CONFIG` | `~/.config/conduit/panel.json` | Which module ids are enabled. The session key sits beside it. |
| `CONDUIT_PANEL_SOURCE_URL` | — | Where the source of **your** panel can be obtained. See below. |
| `CONDUIT_PANEL_SECURE_COOKIES` | `false` | `true` behind a proxy that terminates TLS. |
| `CONDUIT_CLI` | `conduit` | The panel asks this for `inspect`; it never imports adapter code. |
| `CONDUIT_ENV_FILE` | `~/.config/conduit/conduit.env` | Read for variable **names** only. |
| `CONDUIT_PANEL_ICONS` | `~/.config/conduit/icons` | Connector artwork. See below. |
| `CONDUIT_STATUS_FILE` | `~/.config/conduit/status.json` | What a `conduit serve` run publishes. Pass the same path to `conduit serve --status-file`. |

## The catalogue

The Catalogue lists every connector, and a connector is in one of three states:

| State | What it means | Source |
| --- | --- | --- |
| **added** / **installed, not added** | conduit found the package. Add or remove it here; added connectors appear under Modules. | `conduit inspect` |
| **built, not installed** | The package exists in this project but is not a dependency of wherever conduit runs. The row shows the `pnpm add` line. | `catalog.json` |
| **requests captured, adapter not built** | No adapter exists. There is nothing to add, so no button is offered. | `catalog.json` |

Adding a connector to the catalogue means adding an entry to `catalog.json` —
never editing the panel. Anything `conduit inspect` can discover must **not** be
listed there: two sources describing one connector can disagree.

`category` comes from the adapter's own manifest (`AdapterCategory` in
`@conduit/core`), so the panel keeps no table of service ids.

**Adding is not installing.** The buttons enable and disable a connector conduit
already found. Installing a package means running a package manager and then
loading third-party code into the process that holds your credentials, so the
panel does not do it — `pnpm add` is a terminal command.

## Tool descriptions are the adapter's own words

The Tools table shows each tool's first sentence, with the whole description on
hover. There is no separate short label, on purpose: a second field would be one
more thing to keep in step with the description a model actually reads, and it
would drift.

A tool carries two: `description`, written for a model and always English —
that one is the contract — and optional `descriptions` by locale, written for a
person. The panel prefers the reader's language and **falls back to the English
one** when the adapter has not written it: a sentence in the wrong language
beats a blank cell, and the panel has no business inventing a translation for
somebody else's tool.

A translation cannot change what a tool promises, only how it is explained. That
separation is the whole reason for two fields rather than one — a wrong
translation is a bad label, never a bad contract.

## Language

The panel follows the browser's language, falls back to English, and remembers
whatever the reader picks in the sidebar. English and Spanish today.

Adding a language means one entry in `src/i18n.ts`. The table is typed
`Record<Locale, Strings>`, so a missing key is a compile error rather than a
blank label; tests additionally reject an empty string and a translation whose
placeholders differ from English.

Copy is authored in English first. The panel's messages are user-facing, so
translations are neutral and professional rather than regional.

## Connector artwork

Drop a file named after the connector id into the icon directory:

```
~/.config/conduit/icons/lupa.png
~/.config/conduit/icons/masmovil.svg
```

`svg`, `png`, `webp`, `jpg` and `jpeg`, up to 512 KB. The panel serves them from
its own origin — the CSP allows `img-src 'self'` and nothing else — and a
connector with no file falls back to its lettering.

This repository ships **no** service artwork, on purpose. Drawing a mark by hand
produces a wrong logo, and committing someone else's mark here would make a
licensing decision on behalf of everyone who clones the project. The person
running the panel supplies the assets they are entitled to use.

## Offering the source

Conduit is AGPL-3.0, and the panel is a network service, so section 13 applies:
**if you serve a modified panel to anyone but yourself, the people using it must
be offered the source of your version.**

Set `CONDUIT_PANEL_SOURCE_URL` to your own repository and the sidebar links it.
With nothing set the sidebar names the licence and offers no link — pointing at
somebody else's repository and calling it this version would be worse than
offering nothing.

Serving it unmodified to yourself alone triggers nothing.

## Exposing it

Behind TLS, with `CONDUIT_PANEL_SECURE_COOKIES=true` and a real passphrase.
`CONDUIT_PANEL_NO_AUTH` cannot be part of that setup — the panel will not let it
be.
