# @pontix/adapter-lupa

Reads [Club Lupa](https://www.lupa.com) (Supermercados Lupa, northern Spain)
through the API of Lupa's own loyalty app: product search and detail, stores,
this week's fresh-food offers, and, with your own token, your tickets (with the
exact price of every line) and your coupons. Read-only.

- Category: `supermarket`, country `ES`.
- Source kind: `private_api`: the app's undocumented API, expect breakage.
- Access: the product, store and offer tools are anonymous. The ticket and
  coupon tools need your own token (see [Signing in](#signing-in-the-main-path)).
- Not offered: activating a coupon (a write), sign-in, registration, the privacy
  settings, and anything about the online shop's prices.
- Field names: the anonymous endpoints were called live on 2026-12-10. The ticket
  and coupon shapes come from the owner's own app traffic; **no call with a token
  has been made yet**, so those two are not confirmed against a live response.

## Why the app, and not the shop

Lupa's online shop (`www.lupaonline.com`) answers even `robots.txt` with a `400
Request Rejected` from an F5 bot filter. Pontix does not forge tokens or spoof a
browser to pass it, so this connector does not use the shop. The loyalty app's API
(`digitalexposer.konvergence.it`, run for Lupa by Konvergence) is plain nginx with
no challenge, signing or attestation, and it is what the owner's own app uses, so
that is what this reads, one request per tool call, rate limited. There is no
shop catalogue price in it: see [Prices](#prices).

## Credentials

| Field | Env | Secret | Needed |
| --- | --- | --- | --- |
| `token` | `PONTIX_LUPA_TOKEN` | yes | Stored by `pontix login lupa` (or pasted by hand). Only for `lupa_list_tickets`, `lupa_get_ticket` and `lupa_list_coupons`. Without it those three answer `auth_required` with the steps; the others work |
| `instanceId` | `PONTIX_LUPA_INSTANCE_ID` | no | Never. The API hands one out to a new caller and the connector saves it; set it only to reuse your app's own |

### Signing in (the main path)

```bash
pontix login lupa
```

It asks for your Club Lupa phone number or card number (either works, as in the app) and
your password, signs in the way the app does, and stores the token Lupa returns.
The panel's Club Lupa card has the same thing as its **Connect** button. A running
server picks the new token up on its own.

- **The password is sent to Lupa as an MD5 hash**, because that is what the app
  itself sends (`{ cardCode, password: md5(password), isEncrypted: "Y" }`). It is a
  plain hash, not a key hidden in the app, and it adds no protection: Lupa takes
  the hash as the password, so it is as sensitive as the password.
- **Pontix does not store the password or its hash**, and never logs, returns or
  puts them in an error. They exist in memory for the one request. Only the token
  is kept, plus the instance id when the sign-in had to take one.
- A wrong user or password answers `auth_failed` ("Club Lupa did not accept that
  phone or card number and password") and nothing is stored.
- When the stored token stops working (for example after signing in again in the
  app), the ticket and coupon tools answer `auth_required` and tell you to run
  `pontix login lupa` again.

The card code the ticket and coupon calls need is read from the token's `sub`
claim (decode only; the server is the one that checks the signature). The token is
a long-lived JWT, so treat it like a password: anyone holding it can read your
tickets and coupons.

### Plan B: paste a token by hand

If signing in does not work for you, capture the token your own app uses and paste
it. Pontix never needs your password for this.

1. On your own device, put an HTTPS proxy between the Club Lupa app and the
   internet (Proxyman, mitmproxy or Charles), and trust its certificate on that
   device.
2. Open the app and look at any logged-in call to
   `digitalexposer.konvergence.it/egapi/api/Lupa/` (the tickets screen will do).
3. Copy the value of its `token` request header: three base64 parts separated by
   dots, starting `eyJ`.
4. Paste it once: in the control panel's Club Lupa card (the `token` field), or as
   `PONTIX_LUPA_TOKEN` in the environment file. Pasting `token: eyJ...`, with
   quotes or after `Bearer` is fine; the connector strips them. A value that is
   not a JWT, or has no `sub`, is refused as `invalid_input` and never echoed.
5. Remove the proxy and its certificate from the device when you are done.

## Tools

| Tool | Read-only | State |
| --- | --- | --- |
| `lupa_search_products` | yes | `query` and `limit` (at most 50). Id, name and image. No price |
| `lupa_get_product` | yes | One product by `id`: nutrition lines as printed (`grasas(20GR)`), ingredients, storage, producer, alcohol, distinctive labels, safety precautions. No price. Label fields are often empty |
| `lupa_find_stores` | yes | `city`, `postalCode` and/or `province` (at least one): storeId, name, address, postal code, city, province, coordinates |
| `lupa_fresh_offers` | yes | One store's fresh-food offers by `storeId`, repeats removed, with **approximate** prices |
| `lupa_list_tickets` | yes | Your tickets newest first: ticketId, date, amount, storeId, amount saved. `limit` and `since` (`YYYY-MM-DD`). Needs the token |
| `lupa_get_ticket` | yes | One ticket by `ticketId`, from its PDF: item lines `{description, priceEur}`, total, VAT breakdown, points earned and accumulated, date, time, till and invoice number. Needs the token |
| `lupa_list_coupons` | yes | Your coupons: `include` is `current` (default), `upcoming` or `both`. Needs the token |

Every tool has English and Spanish descriptions. None is declared as third-party
data: products, stores and offers are the chain's own, and tickets and coupons are
your own. No tool returns the payment-card line of a ticket, your customer number
or the card code.

### Prices

- **Fresh offers are approximate.** The API sends `PVP` as an integer: it rounds
  to the euro, so 9,95 EUR arrives as 10. The result is named `approxPriceEur`,
  carries a `priceNote` saying so, and the tool description says it. Use it as a
  guide, never as the till price.
- **Product search and detail carry no price at all.**
- **Your tickets are exact.** `lupa_get_ticket` reads what you were charged, line
  by line, so over time they are the way to learn a product's real price.

### Stores

`getStoresByFilter` answered an error unless it got a city, a postal code and a
province together, so this tool does not use it. It reads the stores of a province
(`getStoreByProvince`) and filters by city and postal code itself: a province, or
a postal code (its first two digits are the province), costs one request after the
province list; a city on its own checks every province Lupa is in (eleven when
this was written).

### Tickets

`getTicketPDF` returns a one-page PDF produced by iTextSharp 4.1.6, with real
text, and this connector reads that text instead of the ticket image. The reader
is in the adapter (`src/pdf.ts`), because an adapter may depend on nothing but
`@pontix/core`: it parses the objects, inflates FlateDecode streams with
`node:zlib`, and takes the text of the `Tj`, `TJ`, `'` and `"` operators, placed
by `Tm`, `Td`, `TD`, `T*` and `cm`, into lines by vertical position.

Limits, so nobody relies on more than is there:

- It refuses, with a message that names the reason: a file over 2 MiB, one that is
  not a PDF, an **encrypted** one, a content filter other than FlateDecode, and
  **Type0 / Identity-H fonts** (their text is a table lookup that needs a
  ToUnicode reader, which this does not have). Text in a simple font is read as
  Windows-1252, which is what WinAnsiEncoding is; custom `/Differences` are not
  applied.
- It does not know glyph widths, so the pieces of a line are joined by two spaces,
  not by the page's spacing. That is enough to split a description from the price
  at its end.
- Only one ticket layout was observed. Lines between the header and the `TOTAL` that
  do not end in a price (a weighed item's `0,456 kg x 3,20`, say) are returned
  as raw text in `unparsedLines` with a note, and a warning appears when the item
  lines do not add up to the total. A multi-unit line is read as an item whose
  description keeps the multiplication. Nothing is dropped silently, except the
  payment-card line (it holds a masked card number) and the customer number, which
  are never returned, and the promotional text under the club block.

## How it works

- Every call carries the app's constant `uuid` header; the API answers `418`
  without it. The anonymous calls work without the app's `Origin` header and
  without a browser User-Agent, so the connector sends an honest
  `pontix-lupa` one.
- `lbinstanceid`: a call with no instance id gets one handed back instead of data.
  The connector takes it, sends it on every later call, saves it through
  `persistCredential` for the next start, and takes a new one (once) when the API
  answers `417`.
- Errors: a rejected token is `auth_required` ("sign in again with `pontix login lupa`"); any
  other `Statuscode` is `upstream_unavailable`; an answer that is not the usual
  `{ Statuscode, Statustext, data }` envelope or a list with a changed shape is
  `upstream_changed`.
- The anonymous results are cached for an hour, tickets and coupons for five
  minutes.
