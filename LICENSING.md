# Licensing

## The short version

| You are | What applies |
| --- | --- |
| Running Pontix on your own machine | AGPL-3.0. Nothing is owed. |
| Modifying it for yourself | AGPL-3.0. Nothing is owed. |
| Publishing your changes | AGPL-3.0. Publish the source. |
| **Offering Pontix to others over a network** | AGPL-3.0 §13 applies: the people using it must be offered the source of **your** version. |
| Contributing a change | AGPL-3.0, with a [DCO](#contributing-the-dco) sign-off on each commit. |

Pontix is free software, licensed under the **GNU Affero General Public
License, version 3**. The full text is in [LICENSE](LICENSE).

No feature is withheld and nothing is sold. There is one licence, it is this
one, and **self-hosting is free forever.**

## Why AGPL and not MIT

Pontix was first released under the MIT licence and relicensed to AGPL-3.0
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

## Contributing: the DCO

Contributions are accepted under the
[Developer Certificate of Origin](https://developercertificate.org/), version
1.1. It is a short statement that you wrote the change, or have the right to
submit it, under the project's licence. There is no agreement to sign and no
form to fill in.

You sign off by adding one line to each commit:

```
Signed-off-by: Your Name <you@example.com>
```

`git commit -s` adds it for you, using the name and email in your git
configuration. A commit without it cannot be merged.

You keep the copyright in what you write. Your contribution is licensed under
AGPL-3.0-only, like the rest of the project, and nothing more is granted. You may
use your own work anywhere else under any terms you like.

## What is free, and what is not published

### Free, and it is all of the code

Every line in this repository is AGPL-3.0. Nothing is withheld, no feature sits
behind a payment, and there is no second branch with the good parts in it:

| | |
| --- | --- |
| `packages/core` | the adapter contract, the auth lifecycle, the mapper engine |
| `packages/mcp-runtime` | the hub, and the drift reporting |
| `packages/cli` | `pontix serve` and `pontix inspect` |
| `packages/panel` | the control panel, complete |
| `adapters/*` | every connector, including future ones |

**Connectors are never sold.** They are also the part with the maintenance
burden and the legal exposure, so charging for access to a service is a line
this project does not cross — see [docs/legal.md](docs/legal.md).

### Not published

Captured request collections for services that have no adapter yet. They are
not in this repository and are not code — they are working notes, and the
service names in `packages/panel/catalog.json` are the only trace of them here.

A connector gets published when someone can maintain it. A catalogue of ten
broken connectors is worse for everyone than two that work.
