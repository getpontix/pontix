# Licensing

## The short version

| You are | What applies |
| --- | --- |
| Running conduit on your own machine | AGPL-3.0. Nothing is owed. |
| Modifying it for yourself | AGPL-3.0. Nothing is owed. |
| Publishing your changes | AGPL-3.0. Publish the source. |
| **Offering conduit to others over a network** | AGPL-3.0 §13 applies: the people using it must be offered the source of **your** version. |
| A company that cannot use AGPL | A commercial licence is available. Ask. |

Conduit is licensed under the **GNU Affero General Public License, version 3**.
The full text is in [LICENSE](LICENSE).

## Why AGPL and not MIT

Conduit was first released under the MIT licence and relicensed to AGPL-3.0
while its author was still its only copyright holder.

The reason is section 13. Under MIT, someone can take this project, host it as a
paid service, keep every improvement private, and owe nothing back. Under AGPL
they may still do all of that — but the people they serve must be offered the
source of the version being served. Improvements return to the project instead
of leaving it.

That is the whole intent: **self-hosting is free forever, and running it as a
service for other people is not a way to take the work private.**

### What the change does not do

Relicensing works forwards only. Any version published under MIT **remains MIT**
for anyone who received it under those terms. Nothing is retroactive and nothing
is taken back.

## Commercial licence

AGPL is a poor fit for some organisations — a policy against copyleft, or a
product that cannot publish its source. For those cases the same code is
available under a commercial licence, and that is how the project is funded.

This is a **dual licence, not a paid tier**: the AGPL version is the whole
project, with nothing withheld and no feature behind a payment. A commercial
licence buys different terms, not more software.

To ask about one, open an issue titled `licensing:` or use the address on the
maintainer's GitHub profile.

## Contributing

Contributions require a signed [Contributor Licence Agreement](CLA.md).

That is not a formality. Offering a commercial licence requires the right to
license every line in the project under terms other than AGPL, and only the
copyright holder of a line can grant that. A contribution with no CLA cannot go
into a commercially licensed build, which is why it cannot be merged.

You keep the copyright in what you write. [CLA.md](CLA.md) says exactly what is
being granted and what is not.

## What is free, what is paid, and what is not published

Read this before you contribute. Not knowing it is how a contributor ends up
feeling they were used, and that is a fair complaint if nobody told them.

### Free, and it is all of the code

Every line in this repository is AGPL-3.0. Nothing is withheld, no feature sits
behind a payment, and there is no second branch with the good parts in it:

| | |
| --- | --- |
| `packages/core` | the adapter contract, the auth lifecycle, the mapper engine |
| `packages/mcp-runtime` | the hub, and the drift reporting |
| `packages/cli` | `conduit serve` and `conduit inspect` |
| `packages/panel` | the control panel, complete |
| `adapters/*` | every connector, including future ones |

**Connectors are never sold.** They are also the part with the maintenance
burden and the legal exposure, so charging for access to a service is a line
this project does not cross — see [docs/legal.md](docs/legal.md).

### Paid, and none of it is software the free version lacks

Two things, and neither is a withheld feature:

1. **A commercial licence.** The same code under different terms, for
   organisations that cannot use AGPL. It buys terms, not software.
2. **A drift feed.** When a service changes shape, the first installation to
   notice can warn every other one — with the keys the service actually sent,
   which is the correction. This cannot be a feature in a repository, because it
   is not code: it is a dataset that only exists because a fleet reports into
   it. A fork copies every line here and starts with nothing in it.

Plus support and installation, which is somebody's time.

That is why the free version never has to be crippled to sell the other one.
The distinction is not *which features* but *what kind of thing*: code is free,
legal terms and an accumulating service are not.

### Not published

Captured request collections for services that have no adapter yet. They are
not in this repository and are not code — they are working notes, and the
service names in `packages/panel/catalog.json` are the only trace of them here.

A connector gets published when someone can maintain it. A catalogue of ten
broken connectors is worse for everyone than two that work.
