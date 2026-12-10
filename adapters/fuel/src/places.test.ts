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

  it("is empty for a municipality with no stations", () => {
    expect(inMunicipality(stations, "Atlantis")).toEqual([]);
  });
});
