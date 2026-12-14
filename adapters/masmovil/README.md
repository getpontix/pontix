# @pontix/adapter-masmovil

Reads your own [MásMóvil](https://yosoymas.masmovil.es) account, read-only: your lines, this
period's data, minutes and SMS (consumed, remaining, included), your plan and add-ons, your
invoices, and each invoice's PDF.

- Category: `telco`, country `ES`.
- Source kind: `private_api`. The data comes from the calls the customer web app makes to
  `api-masmovil.masmovil.es`, which are undocumented, so they can break without warning.
- Access: your own account, read-only. **No credential is stored.**
- Field names confirmed 2026-12-14 against a live account for the endpoints and fields below.
  Everything else is read leniently (a missing field is `null`) and the essentials are validated:
  a clearly different shape is `upstream_changed`.

## You sign in once, in the Pontix browser

The sign-in has a reCAPTCHA, so Pontix never automates it. **You** sign in by hand at
<https://yosoymas.masmovil.es> in the Pontix browser (the compose `browser` service, through
`PONTIX_LOGIN_CDP_URL`; without it every tool answers `not_supported`).

The web app keeps a short-lived token (about 5 minutes) in `localStorage` under
`ecare-credentials-store` and renews it by itself from its own cookie. The manifest declares
that location (`browserAuth`), and the runtime signs this connector's calls with the token:
the connector's code never sees it. Signed out, the call fails with `auth_required`; sign in again
and ask again. See
[Signing requests with the site's own token](../../docs/connectors.md#signing-requests-with-the-sites-own-token).

## Tools

All are read-only. Ids are digits; the invoice number is letters and digits (`MC` and digits).

| Tool | Input | Returns |
| --- | --- | --- |
| `masmovil_list_lines` | none | `accounts[]`: `accountId`, `contractType`, `billingPeriod {start,end}`, `nextBillingDate`, and `lines[]`: `subscriptionId`, `phoneNumber`, `type`, `connectionType`, `status`. Cached 5 minutes |
| `masmovil_get_usage` | optional `subscriptionId` (default: every line of every account) | `lines[]`: `subscriptionId`, `phoneNumber` and `usage {data[], calls[], sms[]}`; each allowance is `{unit, consumed, remaining, included, unlimited, expiresAt, shared}` with `unit` `MB`, `seconds` or `sms`. When `unlimited` is true, `remaining` and `included` are null. A value the API did not give is null. With every line, a line that fails carries `error` instead of `usage`; if all fail, the call fails. Cached 1 minute |
| `masmovil_get_plan` | optional `subscriptionId` (default: every line) | `lines[]`: `plan {products[], bonuses[], voiceBonuses[]}`; a product has `id`, `name`, `productType`, `status`, `activationDate`, `expirationDate`, `daysToReset`, and the specification's `data`, `voiceAmount`, `shareData`; a bonus has `id`, `description`, `bonusType`, `consumption`, `billingPrice`, `status`. Cached 5 minutes |
| `masmovil_list_invoices` | optional `accountId` (default: every account) | `accounts[]`: `accountId`, `total`, `skipped`, `invoices[]`: `invoiceNumber`, `invoiceDate`, `period {start,end}`, `payDate`, `status`, `currency`, `grossAmount`, `taxRate`, `taxAmount`, `netAmount`, `formattedTotal`. Cached 10 minutes |
| `masmovil_get_invoice_pdf` | `invoiceNumber`, optional `accountId` (default: the account whose list has the invoice) | saves `masmovil-<invoiceNumber>.pdf` in the file store and returns `accountId`, `invoiceNumber`, `name`, `mimeType`, `size`, `expiresAt` and `url`, a link the owner opens in the panel. The model never receives the bytes |

`get_usage` and `get_plan` default to every line rather than guessing which one matters: a
household often has a mobile line and a fixed one, and the answer says which is which.

## Policy

- The customer record (`/customers-api/customers/{id}`: name, address, email, ID number) is never
  requested, and no tool returns those. A test fails if a call to it is ever made.
- Every call carries the three headers the site's own app sends (`x-brand: masmovil`,
  `x-front-platform: ecare`, `accept: application/json`); without them the API answers 400.
- The invoice document is fetched as bytes (`responseType: "base64"`) and must start with `%PDF-`;
  the site labels it as JSON, so the content type proves nothing. Anything else is `upstream_changed`.
- Nothing is written to your account. Keep use personal and low-volume; the terms of the service may
  restrict automated access ([../../docs/legal.md](../../docs/legal.md)).

## Errors

| Situation | Error |
| --- | --- |
| No browser configured | `not_supported` |
| Signed out of the site (no usable token, HTTP 401 or 403 after the runtime's one renewal) | `auth_required` |
| HTTP 429 | `rate_limited` |
| HTTP 5xx, or the browser cannot reach the site | `upstream_unavailable` |
| A named line, account or invoice that is not yours (HTTP 404), a malformed id | `invalid_input` |
| Another 4xx, a body that is not JSON, an essential field missing, a document that is not a PDF | `upstream_changed` |

## What is not confirmed

- SMS allowances and unlimited allowances: read defensively (a word such as `UNLIMITED`, or a
  negative amount, means unlimited), but not yet seen on a live account.
- The shape of `voice` add-ons, `billingPeriod` on an invoice, and the value types of `consumption`
  and `billingPrice`: copied as the API gives them when they are scalars or flat objects.
- Fixed-line consumption: the endpoint may have nothing for a fibre line; `get_usage` then shows an
  `error` on that line without hiding the others.

Not offered: signing in, changing the account or the plan, the customer record, and MásMóvil Energía.
