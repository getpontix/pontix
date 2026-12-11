# @pontix/adapter-datadis

Your own household electricity data from [Datadis](https://datadis.es), the platform
where the Spanish electricity distributors (i-DE, e-distribución, UFD and the rest)
publish the meter readings of every supply, whatever company bills it. It answers
"how much did I use this month against last month", "at what hours do I use most" and
"did I get close to my contracted power".

- Category: `utility`, country `ES`.
- Source kind: `official_api`.
- Access: read-only, with the NIF or NIE and the password of your own Datadis account.
- **Verified live on 2026-12-11** with one account (distributor Viesgo): the four tools
  returned real data matching the field names taken from open-source clients
  (python-edata, MrMarble/datadis). Other distributors may differ; expect
  `upstream_changed` where they do.
- `datadis_get_consumption` adds a `coverage` block: first and last day with readings,
  `missingDays` (no reading at all, up to the last day with data) and `incompleteDays`
  (fewer hours than the day has; 23 or 25 on the clock-change days). Days after the last
  day are not published yet (about two days), not missing.
- Not offered: invoices and prices (they belong to the billing company), quarter-hourly
  data, and supplies you only have authorised access to.

## Credentials

| Field | Environment variable | Secret |
| --- | --- | --- |
| `nif` | `PONTIX_DATADIS_NIF` | yes |
| `password` | `PONTIX_DATADIS_PASSWORD` | yes |
| `baseUrl` (testing only) | `PONTIX_DATADIS_BASE_URL` | no |

You need the account holder's own Datadis login. `baseUrl` decides which host the NIF and
password are sent to and must be https (or a local stub); leave it unset.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `datadis_list_supplies` | yes | The supply points: cups, address, distributor, point type, validity |
| `datadis_get_contract` | yes | Contracts newest first, the one in force marked `current` |
| `datadis_get_consumption` | yes | kWh over a range of months, by month, day or hour |
| `datadis_get_max_power` | yes | Maximum power readings, the highest, and the comparison with the contracted power |

- `cups` is optional when the account has one supply. With several, a call without it is
  refused with the list of cups.
- `from` and `to` are months, `YYYY-MM`. The default is last month and this one. A range
  is at most 24 months and no older than 23 months before the current one, which keeps
  every month inside Datadis's two-year window. Anything else is refused before a query
  is sent.
- `datadis_get_consumption` takes `granularity`: `month`, `day` (default) or `hour`.
  Hourly rows cover one month at most (about 744 rows); a wider range is refused with a
  hint to use `day`. For `month` and `day` the result also carries `byHourOfDay`, the
  average use in each hour of the day, and `busiestHour`. `totals` carry the kWh and how
  many hourly readings were real meter reads and how many estimated. Months that came back
  empty are listed in `monthsWithoutData`: the latest days are often not published yet.
- `datadis_get_max_power` returns at most 200 readings (the highest, in date order;
  `truncated` says so), the overall `max`, and `comparison` with the contract in force
  today, left out (`null`) when the contract cannot be read.

## How it reads the data

Base `https://datadis.es`. The sign-in is `POST /nikola-auth/tokens/login` with a form
(`username` = the NIF, `password`); the answer is the bearer token as plain text. Data
is `GET /api-private/api/<name>-v2`: `get-supplies-v2`, `get-contract-detail-v2`,
`get-consumption-data-v2` (`measurementType=0`, hourly) and `get-max-power-v2`.

- Months are queried one at a time (`startDate=endDate=YYYY/MM`), because some
  distributors fail multi-month ranges.
- Hour labels `01:00` to `24:00` name the hour that ENDS, so the hour starts at the label
  minus one. A spurious `00:00` row on a complete day is dropped. Days of 23 and 25 hours
  (the clock changes) keep every hour, and a repeated hour is kept as its own row.
- `obtainMethod` `Real` is a meter read; anything else counts as an estimate.
- Datadis limits an identical query to about once every 24 hours, and answers 429 beyond
  it. Every query result is kept in memory for 24 hours, empty ones included, and
  concurrent callers share one fetch. A 429 is `rate_limited`.
- Wrong credentials come back as HTTP 500 "Bad credentials"; only that is read as
  `auth_failed` (and stops further sign-in attempts until the credentials change). Any
  other 5xx or a timeout is `upstream_unavailable`; an unexpected shape is
  `upstream_changed`, naming the keys and never the values.
- Data calls allow up to two minutes, because Datadis can be slow.
- Field names live in `mappers.json`; the contracted power list is the one field read by
  name in code, because a mapper cannot read an array.

## Limits, said plainly

- Nothing here has run against a live account yet (see above).
- Terms of use for third-party tools on your own Datadis login are not confirmed; Home
  Assistant integrations do the same.
- Readings are the distributor's, and the most recent days or the last month may be
  missing or estimated.
