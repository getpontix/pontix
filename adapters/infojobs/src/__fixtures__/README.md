# Fixtures

Files named `*.capture.json` are trimmed copies of live responses, scrubbed.

| File | Endpoint | Recorded | Shape |
| --- | --- | --- | --- |
| `search.capture.json` | `GET /webapp/offers/search?keyword=desarrollador&page=1` | 2026-12-06, anonymous | `{ offers[], navigation }`; four offers cut from a 22-offer page, with the response's `aggregation`, `search`, `overview`, `segmentation` and tracking blocks dropped |
| `offer.capture.json` | `GET /webapp/3/offer-searcher/offer/{code}` | 2026-12-06, anonymous | one offer detail object, without the `segmentation`, `trackingProperties`, `candidate` and `normalization` blocks |

Key names and structure are the real ones. Both calls carried no credentials and
no cookies: `accept: application/json` and an ordinary browser `User-Agent` were
enough (without a User-Agent the site answers 456).

## What was scrubbed

Offers are employers' texts. Replaced with synthetic but well-formed values:
every offer code, title, description, company name, company link and id, logo
URL (kept only as `https://cdn.example/<file>`) and the slug inside each
`link`. City and province names, contract types, salary figures and dates are
the real ones: they identify nobody.

Things that are **not** real, and the tests depend on them:

- The second search row's description carries an invented email and phone
  number, to cover redaction.
- The detail's HTML description is hand-written, with an entity (`&amp;`,
  `&nbsp;`), a `<br>` and a list, to cover the HTML-to-text conversion; its
  second list item carries an invented email and phone number.
- Rows 3 and 4 are real shapes that matter: no salary (`salary` absent from the
  map as `null`) and, on row 4, no `teleworking` at all.

## Adding or refreshing one

Capture with an anonymous `curl` that sends a browser `User-Agent`, trim it,
scrub it the same way, and `rg` the result for the real codes, company names
and slugs before it is committed. Never commit a response as it came.
