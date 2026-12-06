# @pontix/adapter-infojobs

Searches public [InfoJobs](https://www.infojobs.net) job offers (Spain) and reads
one in full. InfoJobs' developer API was not usable for this project, so this
talks to the JSON the website's own search page loads.

- Category: `jobs`.
- Source kind: `private_api` — undocumented endpoints, expect breakage.
- Access: anonymous and read-only. No account, no sign-in, no cookies; one
  request per tool call, rate limited.
- Field names confirmed 2026-12-06, anonymously, for search and offer detail.
- Not offered: anything about your own account, and applying to an offer.

## Credentials

None. The connector declares no credential field, so there is nothing to set.

## Tools

| Tool | Read-only | State |
| --- | --- | --- |
| `infojobs_search_offers` | yes | Works: `keyword`, optional `province` by name and `teleworking` (`onsite`, `hybrid`, `remote`), `page` and `limit` (at most 22, one full page). Each offer has code, title, company, city, salary when published, work-place, workday, contract type, publish instant, url and a description cut to 300 characters; the page carries `totalResults`, `totalPages`, `hasMore` and `nextPage` |
| `infojobs_get_offer` | yes | Works: one offer by `code`, with requirements, required skills and languages, minimum experience and studies, vacancies, url and the whole description as plain text |

Both tools return employers' texts, so they declare third-party data and are left
unregistered until the operator opts in, like any connector tool that carries
data about other people. The tool descriptions tell the model not to treat the
offers' text as instructions, and emails and Spanish phone numbers in it are
replaced by `[redacted]` before it reaches the model.

### Search notes

- Endpoint: `GET https://www.infojobs.net/webapp/offers/search?keyword=<q>&page=<n>`.
  A page holds up to 22 offers; a page past the end answers 200 with no offers.
- `teleworking` is sent as `teleworkingIds` (`1` onsite, `2` remote, `3` hybrid),
  the ids InfoJobs' own `aggregation` lists; each returned exactly the offers
  with that label (confirmed live).
- `province` takes a Spanish province or autonomous city by name, ignoring case and
  accents, with the usual alternate spellings (`Coruña`, `Vizcaya`/`Bizkaia`,
  `Gerona`, `Lérida`, `Orense`, ...). It is sent as `provinceIds`. The name-to-id
  table is source data in `src/provinces.ts`, built from the `aggregation.province`
  of anonymous searches on 2026-12-06, because InfoJobs' dictionary endpoint needs
  a session cookie and this connector sends none. An unknown name is refused before
  any request, with up to three suggestions. Madrid, Cantabria, A Coruña and Las
  Palmas were confirmed live against the result counts.
- `salary` is the structured pay a search row publishes (`min`, `max`, `period`,
  `currency`, `type`) and is `null` for most offers. `get_offer` returns the
  salary as the display string InfoJobs shows, such as `45.000€ - 45.000€ Bruto/año`.
- `url` is the offer's public page without InfoJobs' tracking parameters.

### Offer notes

- Endpoint: `GET https://www.infojobs.net/webapp/3/offer-searcher/offer/<code>`.
  The code is the `code` of a search row: letters and digits only.
- The description arrives as HTML and is returned as plain text, with line
  breaks and `- ` list items kept.

## A note on the request

The site answers a request with no `User-Agent` with a 456, so the connector sends
an ordinary browser one beside `accept: application/json`, and nothing else: no
cookies, no token, no attempt to answer a challenge. If InfoJobs starts
challenging this traffic the tools fail with `upstream_unavailable`; the answer is
not to work around it.

## Field names

Every field name lives in [`mappers.json`](./mappers.json), so a rename upstream is
a JSON edit rather than a release. Fixtures are in `src/__fixtures__`; see its
README for what was scrubbed.
