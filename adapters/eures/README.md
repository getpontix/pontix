# @pontix/adapter-eures

Pontix connector for [EURES](https://europa.eu/eures), the European job mobility portal: vacancies from the
public employment services of every EU/EEA country. Anonymous and read-only: it reads what a visitor to the
portal sees, from the JSON API the portal's own web app calls.

**Status: in progress.** The package is `private` until the tools land. This version only ships the building
blocks (request builders and the parsers for a search answer and a vacancy answer). The connector's tools are
not registered yet, so it does nothing when installed.

## What is here

- `src/urls.ts`: `searchRequest` builds the `POST` (URL and JSON body) for one page of a search: keyword,
  country (default `es`), a NUTS region inside it, schedule, experience, how recently it was posted and the page.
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
