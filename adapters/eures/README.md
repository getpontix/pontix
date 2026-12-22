# @pontix/adapter-eures

Pontix connector for [EURES](https://europa.eu/eures), the European job mobility portal: vacancies from the
public employment services of every EU/EEA country. Anonymous and read-only: it reads what a visitor to the
portal sees, from the JSON API the portal's own web app calls.

## Tools

| Tool | What it does |
| --- | --- |
| `eures_search_offers` | One page of 25 vacancies, newest first. Filters: `keyword`, `country` (ISO code, default `es`), `region` (NUTS code), `schedule` (`fulltime`, `parttime`, `flextime`), `experience` (`none`, `up-to-1y`, `1-2y`, `2-5y`, `5y+`), `postedWithin` (`day`, `3days`, `week`, `month`) and `page` (1 to 40). |
| `eures_get_offer` | One vacancy by the `id` a search returns, in `lang` (default `es`) when it has that translation. |

Both are read-only, need no account, carry the third-party-data flag `vacancy text written by employers` and
cache their answer for five minutes. The connector says who it is (`pontix-eures`) and goes through the shared
HTTP client, so the rate limit and bounded retries apply. Errors use the existing kinds: a vacancy that is gone
is `invalid_input`, a refusal, a web page instead of data or a 5xx is `upstream_unavailable`, a 429 is
`rate_limited`, and an answer that no longer has the expected shape is `upstream_changed`.

## Building blocks

- `src/urls.ts`: `searchRequest` builds the `POST` (URL and JSON body) for one page of a search: keyword,
  country (default `es`), a NUTS region inside it, schedule, experience, how recently it was posted or updated and the page.
  `offerUrl` builds the detail `GET`, `webUrl` the vacancy's page on the portal for a person to open, and the
  `parse*` helpers validate inputs before any request.
- `src/parse.ts`: `parseSearch` reads a search answer into vacancy summaries; `parseOffer` reads one vacancy from
  the profile in the language asked for, else the vacancy's preferred language.
- `src/text.ts`: HTML-to-text helpers and redaction of emails and phone numbers (Spanish, international and
  national forms).

## Privacy

A vacancy's detail carries `personContacts`: names, emails and phone numbers of the people who posted it. The
parsers never read that member, so it cannot reach an output, and free text an advertiser wrote (description,
application instructions) goes through the redaction above. The tests assert that no contact name, email or phone
of the fixtures appears anywhere in a parser's output. Fixtures are invented; none holds a real person's data.

## Values confirmed against the live API (2026-12-22)

| Filter | Values |
| --- | --- |
| `publicationPeriod` | `LAST_DAY`, `LAST_THREE_DAYS`, `LAST_WEEK`, `LAST_MONTH` (others, such as `TODAY`, are a server error) |
| `positionScheduleCodes` | `fulltime`, `parttime`, `flextime` |
| `requiredExperienceCodes` | `none_required`, `up_to_1_year`, `between_1_and_2_years`, `between_2_and_5_years`, `more_than_5_years` |
| `locationCodes` | an ISO country code (`es`) or a NUTS code (`es30`) |
| `resultsPerPage` | 50 works, 80 answers nothing; the connector asks for 25. `page` is 1-based |

## Licence

AGPL-3.0-only.
