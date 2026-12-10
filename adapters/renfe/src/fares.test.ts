import { describe, expect, it } from "vitest";
import { dwrReply, TRAINS_REPLY } from "./__fixtures__/fares.js";
import { parseDwrReply } from "./dwr.js";
import { decodeHtml, mapFareSearch, parsePrice } from "./fares.js";

describe("parsePrice", () => {
  it("reads comma decimals and thousands separators", () => {
    expect(parsePrice("40,05")).toBe(40.05);
    expect(parsePrice("53,5")).toBe(53.5);
    expect(parsePrice("1.234,50")).toBe(1234.5);
    expect(parsePrice("67")).toBe(67);
    expect(parsePrice(" 12,30 € ")).toBe(12.3);
    expect(parsePrice(35)).toBe(35);
  });

  it("refuses what is not a price", () => {
    for (const raw of ["", "abc", "-4,00", "1,2,3", null, undefined, true]) expect(parsePrice(raw as never)).toBeNull();
  });
});

describe("decodeHtml", () => {
  it("decodes the euro sign Renfe writes as a numeric entity, named entities and strips tags", () => {
    expect(decodeHtml("Cambio (10 &#128; + diferencia)")).toBe("Cambio (10 € + diferencia)");
    expect(decodeHtml("Un cambio gratuito, siguientes 10 &#128")).toBe("Un cambio gratuito, siguientes 10 €");
    expect(decodeHtml("Convi&eacute;rtelo en <b>Elige</b> por 30&nbsp;&euro; &amp; m&aacute;s &#x41; &unknown;")).toBe(
      "Conviértelo en Elige por 30 € & más A &unknown;",
    );
  });
});

describe("mapFareSearch", () => {
  const result = mapFareSearch(parseDwrReply(TRAINS_REPLY));

  it("maps a direct journey with its fares, decoded", () => {
    expect(result.from).toBe("SANTANDER");
    expect(result.to).toBe("MADRID-CHAMARTÍN-CLARA CAMPOAMOR");
    expect(result.journeys).toHaveLength(2);
    expect(result.journeys[0]).toEqual({
      departs: "07:05",
      arrives: "11:19",
      durationMinutes: 254,
      direct: true,
      trainTypes: ["Intercity"],
      transferMinutes: null,
      available: true,
      cheapestEur: 40.05,
      fares: [
        {
          name: "Básico",
          priceEur: 40.05,
          conditions: [
            "Permite 1 cambio hasta 24 horas antes (10 € + diferencia de precio)",
            "Cambio de titular con coste",
            "No reembolsable",
            "Equipaje: hasta 3 bultos (máx.25kg)",
          ],
        },
        expect.objectContaining({ name: "Elige", priceEur: 44.05 }),
      ],
    });
  });

  it("maps a connection: two train types and the wait between them", () => {
    expect(result.journeys[1]).toMatchObject({
      departs: "09:20",
      direct: false,
      trainTypes: ["Regional", "AVE"],
      transferMinutes: 60,
      cheapestEur: 53.5,
    });
  });

  it("marks a sold-out train and a train with no fare as unavailable, with no price", () => {
    const reply = (extra: string) =>
      parseDwrReply(
        dwrReply(
          "1",
          `{listadoTrenes:[{listviajeViewEnlaceBean:[{horaSalida:"10:00",horaLlegada:"12:00",directo:true,${extra}}]}]}`,
        ),
      );
    const soldOut = mapFareSearch(reply('completo:true,tarifasDisponibles:[{titulo:"Básico",precioTarifa:"30,00",prestaciones:[]}]'));
    expect(soldOut.journeys[0]).toMatchObject({ available: false, cheapestEur: null, fares: [] });
    const noFare = mapFareSearch(reply("completo:false,tarifasDisponibles:[]"));
    expect(noFare.journeys[0]).toMatchObject({ available: false, cheapestEur: null });
  });

  it("skips a fare it cannot price and a journey with no times", () => {
    const out = mapFareSearch(
      parseDwrReply(
        dwrReply(
          "1",
          '{listadoTrenes:[{listviajeViewEnlaceBean:[{horaSalida:"10:00",horaLlegada:"12:00",tarifasDisponibles:[{titulo:"X",precioTarifa:"?"},{titulo:"Y",precioTarifa:"9,9"}]},{horaSalida:null}]}]}',
        ),
      ),
    );
    expect(out.journeys).toHaveLength(1);
    expect(out.journeys[0]?.fares).toEqual([{ name: "Y", priceEur: 9.9, conditions: [] }]);
  });

  it("returns no journeys, not an error, when there are no trains", () => {
    expect(mapFareSearch(parseDwrReply(dwrReply("1", "{listadoTrenes:[]}")))).toEqual({ from: null, to: null, journeys: [] });
  });

  it("says the site changed when the train list is missing, and unavailable when it reports an error", () => {
    expect(() => mapFareSearch({ other: 1 })).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => mapFareSearch("nope")).toThrowError(expect.objectContaining({ code: "upstream_changed" }));
    expect(() => mapFareSearch(parseDwrReply(dwrReply("1", "{listadoTrenes:[{hayError:true,cdgoError:\"X\"}]}")))).toThrowError(
      expect.objectContaining({ code: "upstream_unavailable" }),
    );
  });
});
