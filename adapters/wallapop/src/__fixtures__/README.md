# Fixtures

Files named `*.capture.json` are trimmed copies of live responses, scrubbed.

| File | Endpoint | Recorded | Shape |
| --- | --- | --- | --- |
| `users-me.capture.json` | `GET /api/v3/users/me` | 2026-11-16, signed in | one account object |
| `search.capture.json` | `GET /api/v3/search/section` (`order_by=closest`, keyword search) | 2026-11-18, anonymous | `{ data: { section: { items[] }, tracking }, meta: { next_page } }`; four ads cut from a 36-ad page |
| `item.capture.json` | `GET /api/v3/items/{id}` | 2026-11-18, anonymous | one item detail object |
| `favorited.capture.json` | `GET /api/v3/user/items/favorited?query=&order_by=newest` | 2026-11-19, signed in | `{ data: [item…], meta }`; two of three favourites |

Key names and structure are the real ones. The search and item calls carried no
credentials at all: `accept`, `x-deviceos: 0`, `origin` and `referer` of
`es.wallapop.com` were enough.

## What was scrubbed

Listings are other people's ads. Replaced with synthetic but well-formed
values: every ad id, seller (user) id, image id and URL (kept only as
`https://cdn.example/<file>`), `web_slug` and `slug`, title, description text,
postal code, and the shipping cost-configuration id. Coordinates are shifted
by a fixed offset (about 2 km), so distances are still plausible but point at no
real home. The `next_page` cursor, a signed token that embeds the search
centre, is the placeholder `NEXT_PAGE_CURSOR_PLACEHOLDER`, and so is the search
centre under `tracking`. Timestamps are shifted back 30 days. City and region
names are kept: they are public place names, not personal data.

Two things are **not** real, and the tests depend on them:

- No ad on the captured page was reserved or unshippable, so the last search row
  is synthetic: `reserved.flag: true` and `item_is_shippable: false`.
- The real response has `item_is_shippable: true` beside
  `user_allows_shipping: false` on some ads (the second row), which is why the
  tool reports the conjunction as `shippingAllowed`.

The third row keeps a real oddity: a city that is not a town ("Centro Militar
Araka").

The favourites capture was signed in and is scrubbed more heavily: every ad id,
seller id, name and slug, title, description and image URL is synthetic
(`https://cdn.example/...`), and the second row's `user_allows_shipping: false`
is set by hand to cover the shipping conjunction. Prices, scores and review
counts are the real ones; they identify nobody.

## Adding or refreshing one

Capture with Proxyman or an anonymous `curl`, trim it, scrub it the same way, and
`rg` the result for the real ids, slugs, postal codes and the search centre
before it is committed. Never commit a response as it came.
