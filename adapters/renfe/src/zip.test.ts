import { describe, expect, it } from "vitest";
import { PontixError } from "@pontix/core/adapter";
import { makeZip } from "./__fixtures__/zip.js";
import { readZipText } from "./zip.js";

const CENTRAL_SIGNATURE = Buffer.from([0x50, 0x4b, 0x01, 0x02]);

describe("readZipText", () => {
  it("reads deflated and stored entries, and only the ones asked for", () => {
    const zip = makeZip([
      { name: "stops.txt", content: "stop_id\n1\n" },
      { name: "agency.txt", content: "stored text", method: 0 },
      { name: "shapes.txt", content: "not wanted" },
    ]);
    const out = readZipText(zip, ["stops.txt", "agency.txt", "missing.txt"], 1_000_000);
    expect([...out.keys()]).toEqual(["stops.txt", "agency.txt"]);
    expect(out.get("stops.txt")).toBe("stop_id\n1\n");
    expect(out.get("agency.txt")).toBe("stored text");
  });

  it("finds the end record behind an archive comment", () => {
    const zip = makeZip([{ name: "a.txt", content: "hello" }], { comment: "x".repeat(500) });
    expect(readZipText(zip, ["a.txt"], 1000).get("a.txt")).toBe("hello");
  });

  it("keeps accented text intact", () => {
    const zip = makeZip([{ name: "a.txt", content: "Cádiz, Alcalá" }]);
    expect(readZipText(zip, ["a.txt"], 1000).get("a.txt")).toBe("Cádiz, Alcalá");
  });

  it("refuses an entry whose declared size is over the cap", () => {
    const zip = makeZip([{ name: "big.txt", content: "a".repeat(5000) }]);
    expect(() => readZipText(zip, ["big.txt"], 1000)).toThrow(PontixError);
  });

  it("caps the real output when the declared size is a lie", () => {
    const zip = makeZip([{ name: "big.txt", content: "a".repeat(5000) }]);
    // Declare 10 bytes in the central directory while the data inflates to 5000.
    zip.writeUInt32LE(10, zip.indexOf(CENTRAL_SIGNATURE) + 24);
    expect(() => readZipText(zip, ["big.txt"], 1000)).toThrow(/inflated/);
  });

  it("refuses an unsupported compression method", () => {
    const zip = makeZip([{ name: "a.txt", content: "x", method: 99 }]);
    expect(() => readZipText(zip, ["a.txt"], 1000)).toThrow(/method 99/);
  });

  it("refuses something that is not a ZIP, and a truncated one", () => {
    expect(() => readZipText(Buffer.from("<html>not a zip, long enough to search</html>"), ["a"], 10)).toThrow(
      PontixError,
    );
    const zip = makeZip([{ name: "a.txt", content: "hello" }]);
    expect(() => readZipText(zip.subarray(0, 20), ["a.txt"], 1000)).toThrow(PontixError);
  });

  it("refuses an encrypted entry", () => {
    const zip = makeZip([{ name: "a.txt", content: "hello" }]);
    zip.writeUInt16LE(1, zip.indexOf(CENTRAL_SIGNATURE) + 8);
    expect(() => readZipText(zip, ["a.txt"], 1000)).toThrow(/encrypted/);
  });
});
