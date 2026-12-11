# @pontix/adapter-fuel

Finds the cheapest fuel at Spanish service stations: around a point, or in a
municipality or province, for one fuel; and every current price of one station.
The data is the open data the Spanish Ministry for the Ecological Transition
publishes: every station must report its prices, and one public service serves
them all, whatever the brand.

- Category: `transport`, country `ES`.
- Source kind: `official_api`.
- Access: anonymous and read-only. No account, no sign-in, no cookies, no key.
- Field names confirmed 2026-12-10, anonymously, against the live service.
- Not offered: price history, maritime stations, routes along a road.

## Data and licence

**Data: Ministerio para la Transición Ecológica y el Reto Demográfico, open data
(datos.gob.es).** Every tool result carries this credit in `attribution`, and every
tool description says it, so a client that shows the result shows the credit. Pontix
modifies nothing and redistributes nothing: it reads the lists on demand and answers
questions about them.

Prices are reported by the stations and refreshed about every 30 minutes. Each
result says when the Ministry took them (`updatedAt`, an ISO-8601 UTC instant,
converted from the service's `dd/MM/yyyy HH:mm:ss` Madrid time).

## Credentials

None. The connector declares no credential field, so there is nothing to set.

## Tools

| Tool | Read-only | What it does |
| --- | --- | --- |
| `fuel_list_products` | yes | The fuels: id, name and short code |
| `fuel_search_stations` | yes | The cheapest stations for one fuel, sorted by price then distance |
| `fuel_get_station` | yes | Every non-empty price of one station, by `stationId` |

### `fuel_search_stations`

- `product`: an id (`4`), a code (`GOA`, `G95E5`) or a plain name (`diesel`,
  `gasolina 95`, `gasolina 98`, `glp`). `95` and `98` mean the E5 grades; ask for
  `G95E10` by code or name for the E10 one. An unknown fuel is refused with the list.
- Where, one of:
  - a point: `latitude` and `longitude`, with `radiusKm` (default 10, at most 50),
    a straight line;
  - a place by name: `municipality` and/or `province` (a name or the province
    number), ignoring case and accents. Both can be combined with a point.
- `limit`: default 10, at most 50. The full national list is never returned.
- `includeRestricted`: default false. Stations that sell only to a restricted group
  (cooperatives, fleets) are left out unless asked for.
- Result: `total` (every match, before `limit`), `returned`, `updatedAt`, and per
  station its `stationId`, brand, address, postal code, municipality, province,
  opening hours, coordinates, `price`, `unit` (`EUR/l`, or `EUR/kg` for gas and
  hydrogen), `distanceKm` (null without a point) and `publicSale`.
- Order: price, then distance, then station id.

### `fuel_get_station`

`stationId` from a search. Returns the station and one entry per fuel it sells, with
the column name the Ministry uses (`Gasoleo A`, `Gasolina 95 E5`, ...) and its price.
A station that does not sell a fuel has no entry for it.

## How it reads the data

Base: `https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes`,
JSON with `Accept: application/json`. The old host `sedeaplicaciones.minetur.gob.es`
answers 503 and is not used.

| Endpoint | Used for | Size |
| --- | --- | --- |
| `/Listados/ProductosPetroliferos/` | the product list | small |
| `/Listados/Provincias/` | province names | small |
| `/EstacionesTerrestres/FiltroProducto/{id}` | searches: one fuel, every station | about 4 MB |
| `/EstacionesTerrestres/` | `get_station`: every fuel, every station | about 12 MB |

- Numbers use a decimal comma (`1,599`, `43,458028`). An empty string means the
  station does not sell that fuel. Both are handled by `mappers.json`.
- The province id key is misspelled `IDPovincia` in the province list; both
  spellings are listed in `mappers.json`.
- Field names live in `mappers.json`, not in code, so a rename upstream is a JSON
  edit. The one exception is the `Precio <product>` columns of the full list, whose
  names are the product names and grow with them; the tool reads every column with
  that prefix.
- The per-product list and the full list are each kept in memory for 30 minutes,
  and concurrent callers share one download. The product and province lists are kept
  for 24 hours. A result that is not `OK` is never cached.
- `ResultadoConsulta` other than `OK`, and any HTTP 5xx, are reported as
  `upstream_unavailable`; a payload without the expected fields is
  `upstream_changed`, naming the keys received and never the values.
- Distances are great-circle kilometres computed locally, rounded to 100 m. They are
  not driving distances.

## Limits, said plainly

- The prices are what the stations declared, up to about 30 minutes old; they are
  not a guarantee of the price at the pump.
- A station with no coordinates cannot appear in a search around a point.
- The first call after 30 minutes downloads 4 MB (a search) or 12 MB (a station
  lookup), which takes a few seconds.
