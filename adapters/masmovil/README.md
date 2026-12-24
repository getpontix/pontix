# @pontix/adapter-masmovil

Reads your own [MásMóvil](https://yosoymas.masmovil.es) account, read-only: your lines, this
period's data, minutes and SMS (consumed, remaining, included), your plan and add-ons, your
invoices, each invoice's PDF, and the electricity and gas you contracted through MásMóvil Energía.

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
and ask again.

**Test the connection** makes the same cheap call as `masmovil_list_lines` (the session's optional
`verify`, run only by `pontix check`; the server start opens no page), so with no session it fails with
`auth_required` instead of passing.

In the panel, **Test the connection** does the first step for you: with no session it opens
<https://yosoymas.masmovil.es> in the Pontix browser, opens the viewer, and runs the test again every
few seconds (for up to 5 minutes) until you have signed in. The test's own page is kept open on the
site when it finds no session, so the browser shows the site at once instead of loading it again. Each retest reuses that tab as it is (it never reloads or focuses it, so a form you are halfway through is safe; an idle tab whose token expired is renewed on a short-lived page of its own); there is never more than one. The site's sign-in moves that tab to `auth.masmovil.es` (declared as `signInOrigins`), and Pontix recognizes it there, so no second tab is opened while you sign in. It only opens the page; the sign-in and the
reCAPTCHA are yours. Without the browser service the panel says the connector needs it. See
[Signing requests with the site's own token](../../docs/connectors.md#signing-requests-with-the-sites-own-token).

## Tools

All are read-only. Account ids are digits; a subscription id is digits, or a UUID for a TV line (always the one `list_lines` shows); the invoice number is letters and digits (`MC` and digits).

| Tool | Input | Returns |
| --- | --- | --- |
| `masmovil_list_lines` | none | `accounts[]`: `accountId`, `contractType`, `billingPeriod {start,end}`, `nextBillingDate`, and `lines[]`: `subscriptionId`, `phoneNumber`, `type`, `connectionType`, `status`. Cached 5 minutes |
| `masmovil_get_usage` | optional `subscriptionId` (default: every mobile and landline line) | `lines[]`: `subscriptionId`, `phoneNumber` and `usage {data[], calls[], sms[]}`; each allowance is `{product, kind, unit, consumed, remaining, included, unlimited, expiresAt, shared, sharedConsumed}` with `unit` `MB`, `seconds` or `sms`, `product` the allowance's name ("INTERNET 50GB") and `kind` its type (`DATA`, `CALL`, ...). When `unlimited` is true, `remaining` and `included` are null and `consumed` is still what was used. `sharedConsumed` (MB) is data only. A value the API did not give is null. With every line, a line that fails carries `error` instead of `usage`; if all fail, the call fails. Cached 1 minute |
| `masmovil_get_plan` | optional `subscriptionId` (default: every mobile and landline line) | `lines[]`: `plan {products[], bonuses[], voiceBonuses[], fixedBonuses[]}`; a product has `id`, `name`, `productType`, `status`, `activationDate`, `expirationDate`, `daysToReset`, `dataMB`, `dataUnlimited`, `voiceSeconds`, `voiceUnlimited`, `sharesData`; a bonus (add-on) has `id`, `description`, `bonusType`, `status`, `unit`, `included`, `consumed`, `remaining`, `unlimited`, `deactivatable` and `price {amountBeforeTax, taxRate, taxAmount, total, currency, formattedTotal}`. Cached 5 minutes |
| `masmovil_list_invoices` | optional `accountId` (default: every account) | `accounts[]`: `accountId`, `total`, `skipped`, `invoices[]`: `invoiceNumber`, `invoiceDate`, `period {start,end}`, `payDate`, `status`, `currency`, `amountBeforeTax`, `taxRate`, `taxAmount`, `total`, `formattedTotal`. Cached 10 minutes |
| `masmovil_get_energy` | none | `contracts[]`: `contractId`, the supply address (`address`, `town`, `postalCode`, `province`) and `electricity` and `gas` (null when absent): `id`, `code`, `state`, `productType`, `priceList {code, name, kind, hasTelcoDiscount, telcoDiscountAmount}`, `lastInvoice {totalAmount, period, startDate, endDate, paymentState}`. A supply with no invoice has `lastInvoice` null; a part that failed on its own is null and named in `error`. Cached 5 minutes |
| `masmovil_get_energy_consumption` | optional `supplyId` (an electricity supply `id` from `get_energy`; default: every electricity supply) | `supplies[]`: `supplyId`, `code` and `consumption {month, monthLabel, daysInMonth, totalKWh, days[]}`, with `days[]` of `{day, weekday, kWh, accuracy}` for this month so far. Electricity only (no gas consumption). Cached 5 minutes |
| `masmovil_get_invoice_pdf` | `invoiceNumber`, optional `accountId` (default: the account whose list has the invoice) | saves `masmovil-<invoiceNumber>.pdf` in the file store and returns `accountId`, `invoiceNumber`, `name`, `mimeType`, `size`, `expiresAt` and `url`, a link the owner opens in the panel. The model never receives the bytes |

`get_usage` and `get_plan` default to every mobile and landline line rather than guessing which one
matters. MásMóvil reports usage and add-ons only for those two types: its internet, TV and Amazon
Prime lines answer HTTP 502, so they are never asked, and naming one is `invalid_input`.

**Amount names.** MásMóvil calls the amount before tax `grossAmount` and the total `netAmount`
(observed: 62.3 + 13.1 tax = 75.4, printed "75,40 €"). To avoid misleading anyone, the connector
returns `amountBeforeTax`, `taxRate`, `taxAmount` and `total`, for invoices and for add-on prices.

## Electricity and gas (MásMóvil Energía)

The "+ Servicios" energy section is a separate web app (`nuevosservicios.masmovil.es`) that the customer
area opens with a one-time **magic link**. The connector does what the site does, all inside the real browser:
it asks the API for the link (a call signed by the runtime with your yosoymas token, as any other),
opens a page of the energy portal, trades the link's `token` parameter (the API answers a link, `https://<auth host>/v1/<id>?token=...`, which is only read, never opened) there for the portal's own access token
(`/app/api/auth/magic-link-exchange`), and reads the contracts with it. The calls run on that page,
same-origin, so no cross-origin permission is needed. The portal origin is in `browserOrigins` but
deliberately **not** a `browserAuth` host: your yosoymas token never goes to it. The portal's token
lives in memory for one tool call, is never returned, stored or logged, and is scrubbed from any error text;
the link is one-time. Signed out of the customer area, the call fails with `auth_required`.

The full invoice history and the PDFs of energy invoices live on a separate portal
(`clientes.masmovilluzygas.es`, its own sign-in), which this connector does not cover: only the last invoice
per supply is shown.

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

- The energy calls were verified live on 2026-12-24 (shapes only); the connector's tests use synthetic data.
  The exact `accuracy` values and the `month` format of the consumption answer are passed through as given.

- SMS allowances: assumed to be like the others with the unit key `amountInUnits` (the first
  numeric value is used otherwise); not yet seen on a live account.
- `voice` and `fixed` add-ons are read like data ones, with seconds as the unit.
- The `prorated` price of an add-on (the first partial period) is not returned.

Not offered: signing in, changing the account or the plan, the customer record, the energy invoice history and gas consumption.
