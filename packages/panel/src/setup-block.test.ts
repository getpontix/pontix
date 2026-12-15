import { describe, expect, it } from "vitest";
import { setupBlock } from "./setup.js";

const CODE = "ABCD-EFGH-JKMN-PQRS-TVWX";

describe("the start-up block with the setup code", () => {
  it("is empty when there is no code, so a panel that is not in setup prints nothing", () => {
    expect(setupBlock(undefined, undefined, { host: "127.0.0.1", port: 7801 })).toBe("");
    expect(setupBlock(undefined, "https://pontix.example.com", { host: "0.0.0.0", port: 7801 })).toBe("");
  });

  it("shows the code on a line of its own, in a framed block", () => {
    const block = setupBlock(CODE, undefined, { host: "127.0.0.1", port: 7801 });
    expect(block).toContain(`Setup code:  ${CODE}`);
    expect(block).toContain("FIRST-RUN SETUP");
    expect(block.split("\n").filter((line) => line.startsWith("====")).length).toBe(2);
  });

  it("points at the public URL when there is one, whatever the bind", () => {
    const block = setupBlock(CODE, "https://pontix.example.com", { host: "0.0.0.0", port: 7801 });
    expect(block).toContain("Open https://pontix.example.com and");
    expect(block).not.toContain("localhost");
  });

  it("points at the loopback address as bound", () => {
    expect(setupBlock(CODE, undefined, { host: "127.0.0.1", port: 7812 })).toContain("Open http://127.0.0.1:7812 and");
  });

  it("turns a wildcard into localhost, which a browser can open, and says what to use elsewhere", () => {
    for (const host of ["0.0.0.0", "::"]) {
      const block = setupBlock(CODE, undefined, { host, port: 7801 });
      expect(block).toContain("Open http://localhost:7801 and");
      expect(block).toContain("From another device, use this machine's address");
    }
  });

  it("brackets an IPv6 address", () => {
    expect(setupBlock(CODE, undefined, { host: "::1", port: 7801 })).toContain("Open http://[::1]:7801 and");
    expect(setupBlock(CODE, undefined, { host: "fd00::5", port: 7801 })).toContain("Open http://[fd00::5]:7801 and");
  });
});
