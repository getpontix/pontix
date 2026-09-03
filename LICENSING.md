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

## Connectors

Adapters live in this repository and carry the same licence.

They are also the part of the project that is **never sold**. Conduit's revenue
comes from the platform — the hub, the auth lifecycle, the drift reporting, the
panel — and never from access to a service. [docs/legal.md](docs/legal.md)
explains why that line exists and where it is drawn.
