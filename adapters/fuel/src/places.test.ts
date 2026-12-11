import { describe, expect, it } from "vitest";
import { DIESEL_PAYLOAD, PROVINCES } from "./__fixtures__/payloads.js";
import { toPriceList, toProvinces } from "./parse.js";
import { inMunicipality, resolveProvinces } from "./places.js";

const provinces = toProvinces(PROVINCES);

describe("resolveProvinces", () => {
  it("matches a name ignoring case and accents, an id, and a short id", () => {
    expect(resolveProvinces(provinces, "cantabria")).toEqual(["39"]);
    expect(resolveProvinces(provinces, "39")).toEqual(["39"]);
    expect(resolveProvinces(provinces, "1")).toEqual(["01"]);
  });

  it("matches either side of a two-name province", () => {
    expect(resolveProvinces(provinces, "Álava")).toEqual(["01"]);
    expect(resolveProvinces(provinces, "araba")).toEqual(["01"]);
  });

  it("knows the Spanish names of provinces the Ministry lists in another language", () => {
    const listed = [
      { id: "48", name: "BIZKAIA" },
      { id: "15", name: "CORUÑA (A)" },
      { id: "07", name: "BALEARS (ILLES)" },
    ];
    expect(resolveProvinces(listed, "Vizcaya")).toEqual(["48"]);
    expect(resolveProvinces(listed, "La Coruña")).toEqual(["15"]);
    expect(resolveProvinces(listed, "Islas Baleares")).toEqual(["07"]);
  });

  it("accepts part of a name when it points at one province", () => {
    expect(resolveProvinces(provinces, "cantab")).toEqual(["39"]);
  });

  it("refuses part of a name that fits several provinces, naming them, instead of searching them all", () => {
    const listed = [
      { id: "39", name: "CANTABRIA" },
      { id: "28", name: "MADRID" },
      { id: "08", name: "BARCELONA" },
    ];
    expect(() => resolveProvinces(listed, "a")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() => resolveProvinces(listed, "a")).toThrow(/fits several provinces: CANTABRIA, MADRID, BARCELONA/);
  });

  it("lists at most twelve candidates and counts the rest", () => {
    const many = Array.from({ length: 15 }, (_, index) => ({ id: String(index + 1).padStart(2, "0"), name: `PROVINCIA ${index + 1}` }));
    expect(() => resolveProvinces(many, "provincia")).toThrow(/PROVINCIA 12 and 3 more\. Give the full name\./);
  });

  it("refuses an unknown province with the list, as invalid_input", () => {
    expect(() => resolveProvinces(provinces, "Atlantis")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() => resolveProvinces(provinces, "Atlantis")).toThrow(/CANTABRIA/);
  });
});

describe("inMunicipality", () => {
  const { stations } = toPriceList(DIESEL_PAYLOAD);

  it("matches the exact name first, ignoring case and accents", () => {
    expect(inMunicipality(stations, "SANTANDER").map((station) => station.id)).toEqual(["1000", "1053", "9632", "16433", "14940", "99999"]);
  });

  it("falls back to a part of the name when nothing matches exactly", () => {
    expect(inMunicipality(stations, "torrel").map((station) => station.id)).toEqual(["1015"]);
  });

  it("refuses part of a name that fits several municipalities, naming them", () => {
    expect(() => inMunicipality(stations, "a")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() => inMunicipality(stations, "a")).toThrow(/fits several municipalities: Camargo, Santander, Torrelavega/);
  });

  it("counts one municipality once however its stations write it", () => {
    const spelled = stations
      .filter((station) => station.municipality === "Torrelavega")
      .flatMap((station) => [station, { ...station, id: "2", municipality: "TORRELAVEGA" }]);
    expect(inMunicipality(spelled, "torrel").map((station) => station.id)).toEqual(["1015", "2"]);
  });

  it("is empty for a municipality with no stations", () => {
    expect(inMunicipality(stations, "Atlantis")).toEqual([]);
  });
});
