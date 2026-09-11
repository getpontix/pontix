import { defineAdapter, type Adapter, type AdapterSession } from "@conduit/core";
import { describe, expect, it } from "vitest";
import { resolve, scrubDeclaredCredentials } from "./credentials.js";

function probe(): Adapter<AdapterSession> {
  return defineAdapter<AdapterSession>({
    id: "probe",
    displayName: "Probe",
    homepage: "https://example.test",
    sourceKind: "private_api",
    category: "other",
    credentials: {
      fields: [
        { name: "password", env: "CONDUIT_PROBE_PASSWORD", description: "", secret: true, required: true },
      ],
    },
    tools: [],
    async createSession() {
      return { async healthcheck() {}, async close() {} };
    },
  });
}

describe("keeping the environment a module was configured with", () => {
  it("writes down this module's variables before they are scrubbed away", () => {
    // The scrub is what stops one module reading another's credentials out of
    // `process.env`. It also means a reload an hour later would find nothing
    // there — so a connector configured by variable would quietly stop working
    // the first time somebody saved an unrelated password in the panel.
    const env = { CONDUIT_PROBE_PASSWORD: "from-env", CONDUIT_OTHER_TOKEN: "not-mine" };
    const adapter = probe();

    const resolved = resolve(adapter, env, undefined);
    scrubDeclaredCredentials([adapter], env);

    expect(env["CONDUIT_PROBE_PASSWORD"]).toBeUndefined();
    expect(resolved.env["CONDUIT_PROBE_PASSWORD"]).toBe("from-env");
  });

  it("writes down its own variables and nobody else's", () => {
    const resolved = resolve(probe(), { CONDUIT_PROBE_PASSWORD: "mine", CONDUIT_OTHER_TOKEN: "theirs" }, undefined);

    expect(Object.keys(resolved.env)).toEqual(["CONDUIT_PROBE_PASSWORD"]);
  });

  it("keeps them even when the module could not be resolved at all", () => {
    // A module missing one field of two still has the other, and a reload that
    // supplies the missing one must not have to re-supply both.
    const resolved = resolve(probe(), {}, undefined);

    expect(resolved.credentials).toBeUndefined();
    expect(resolved.env).toEqual({});
  });
});
