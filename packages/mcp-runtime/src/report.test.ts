import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StatusReporter, type StatusReport } from "./report.js";

describe("the status report and the third-party data flag", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function publish(options?: ConstructorParameters<typeof StatusReporter>[1]): StatusReport {
    const dir = mkdtempSync(join(tmpdir(), "pontix-report-"));
    dirs.push(dir);
    const path = join(dir, "status.json");
    new StatusReporter(path, options).modules([]);
    return JSON.parse(readFileSync(path, "utf8")) as StatusReport;
  }

  it("says the server runs with the flag", () => {
    expect(publish({ allowThirdPartyData: true }).allowThirdPartyData).toBe(true);
  });

  it("says plainly that it does not, so a reader can tell it from an older server", () => {
    expect(publish({ allowThirdPartyData: false }).allowThirdPartyData).toBe(false);
  });

  it("leaves the field out when the reporter was not told", () => {
    expect(publish()).not.toHaveProperty("allowThirdPartyData");
  });
});
