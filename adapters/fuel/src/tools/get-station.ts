import { defineTool, PontixError, z } from "@pontix/core/adapter";
import { ADAPTER_ID } from "../mappers.js";
import { ATTRIBUTION } from "../shapes.js";
import type { FuelSession } from "../session.js";

export const getStationInput = z.object({
  stationId: z.string().trim().regex(/^\d{1,8}$/, "A station id is 1 to 8 digits").describe("The stationId from fuel_search_stations"),
});

export const getStationTool = defineTool<FuelSession, typeof getStationInput>({
  name: "get_station",
  description:
    "Every current price of one station, by the stationId a fuel_search_stations result gave: brand, address, opening hours, coordinates, " +
    "and one entry per fuel it sells with its price in euros (per litre, or per kilogram for gases). Says when the prices were taken (updatedAt). Needs no account. " +
    ATTRIBUTION,
  descriptions: {
    es:
      "Todos los precios actuales de una gasolinera, por el stationId que dio un resultado de fuel_search_stations: rótulo, dirección, horario, coordenadas, " +
      "y una entrada por cada combustible que vende con su precio en euros (por litro, o por kilo en los gases). Indica cuándo se tomaron los precios (updatedAt). No necesita cuenta. " +
      "Datos: Ministerio para la Transición Ecológica y el Reto Demográfico, datos abiertos (datos.gob.es).",
  },
  input: getStationInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session, input) {
    const list = await session.allStations();
    const found = list.stations.find((station) => station.id === input.stationId);
    if (found === undefined) {
      throw new PontixError("invalid_input", `No station with id ${input.stationId}. Take the stationId from fuel_search_stations.`, { adapterId: ADAPTER_ID });
    }
    return {
      attribution: ATTRIBUTION,
      updatedAt: list.updatedAt,
      station: {
        stationId: found.id,
        brand: found.brand,
        address: found.address,
        postalCode: found.postalCode,
        locality: found.locality,
        municipality: found.municipality,
        province: found.province,
        hours: found.hours,
        latitude: found.latitude,
        longitude: found.longitude,
        publicSale: found.saleType !== "R",
      },
      prices: found.prices.map((entry) => ({ product: entry.product, price: entry.price })),
    };
  },
});
