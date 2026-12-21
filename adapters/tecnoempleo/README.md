# @pontix/adapter-tecnoempleo

Searches IT and telecom job offers in Spain on [Tecnoempleo](https://www.tecnoempleo.com), the Spanish
IT job board, with keyword, province, remote-mode and experience filters, and reads one offer, as a
visitor to tecnoempleo.com sees them.

- Category: `jobs`, country `ES`.
- Source kind: `private_api`. The data is what the site's own pages hold: the offer cards of a results
  page, and the schema.org `JobPosting` JSON an offer page embeds (`application/ld+json`). It is not a
  documented API and can change without warning.
- Access: anonymous and read-only. No account, no sign-in, no credential.
- **Plain HTTP, no browser.** The connector goes through the shared HTTP client (rate limit, bounded
  retries, timeout) and identifies itself as `pontix-tecnoempleo`; it does not pass for a browser and
  sends no cookie.
- Page shapes confirmed 2026-12-21 against the live site.

## Policy

The connector never forges or replays a token and never sends a cookie. If the site answers a bot
check (an interstitial such as "Just a moment", or a captcha page) instead of the page, the tool
reports `upstream_unavailable` and does not retry past it or try to get around it. The site's terms
may forbid automated access even so: read them before you connect, and keep it personal and
occasional. One page is read per call.

## Credentials

None. The connector declares no credential field.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `tecnoempleo_search_offers` | yes | Optional `keyword`, `province` (a Spanish province name), `remote` (`remote`, `hybrid` or `onsite`), `minExperience` (`none`, `1y`, `2y`, `3y`, `3-5y`, `5y+` or `10y+`) and `page` (1 to 60, default 1, 30 offers each). Returns the `page`, `hasNextPage`, `count` and, per offer: `id`, `url`, `title`, `company`, `workplace`, `remoteMode` when the card says it plainly, `postedAt`, `updated`, `skills`, `role` and a short `snippet`. Cached 5 minutes |
| `tecnoempleo_get_offer` | yes | `offer`: an offer URL on `https://www.tecnoempleo.com`, or the bare id (the hex digits after `rf-`, with or without the prefix). Returns the title, company, `datePosted`, `validThrough`, `employmentType`, `remote`, `location`, the whole `description`, `baseSalary` when published, `experience`, `contractType`, `workday`, `role` and `skills`. Cached 5 minutes |

Both tools return text written by advertisers, so each declares `thirdPartyData` and is left
unregistered until you allow it. Phone numbers and emails in descriptions and snippets are replaced
by `[redacted]`.

### Filters

| Input | URL parameter |
| --- | --- |
| `keyword` | `te=<keyword>` |
| `province` | `pr=,<code>,` (the code of the site's own province list; name matching ignores case and accents) |
| `remote` | `en_remoto=,<1 remote, 2 onsite, 3 hybrid>,` |
| `minExperience` | `ex=,<code>,` |
| `page` N (2 and on) | `pagina=N` |

An unknown province is `invalid_input` and the message lists the names the site accepts, before any
request. Every other filter the site offers is left out on purpose.

## How a call runs

One `GET` per call, of the search URL above or of the offer URL. Only `https://www.tecnoempleo.com`
is ever requested, so a link to another host in a tool input is refused. A bare offer id is asked for
at `/oferta/rf-<id>`.

## Errors

| Situation | Error |
| --- | --- |
| HTTP 429 (after the shared client's own retries) | `rate_limited` |
| The page lost the cards, counts or `JobPosting` data the connector reads | `upstream_changed` |
| HTTP 5xx, a non-HTML answer, a bot-check page, or a 401 or 403 (the site refusing) | `upstream_unavailable` |
| HTTP 404 or 410, an unknown province, or an input that is not an offer URL or id | `invalid_input` |

## What is not confirmed

- Whether the site resolves a bare id at `/oferta/rf-<id>` without the title and skills segments of
  its own URLs. When it does not, the offer URL from a search result always works.
- Whether the site would one day block a client that identifies itself.

Not offered: sign-in, applying to an offer, saved offers and company pages.

## Licence

AGPL-3.0-only.
