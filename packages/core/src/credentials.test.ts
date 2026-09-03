import { describe, expect, it } from "vitest";
import { ConduitError } from "./errors.js";
import { redact, resolveCredentials, type CredentialSpec } from "./credentials.js";

const SPEC: CredentialSpec = {
  fields: [
    { name: "email", env: "CONDUIT_X_EMAIL", description: "Account email", secret: false, required: true },
    { name: "password", env: "CONDUIT_X_PASSWORD", description: "Account password", secret: true, required: true },
    { name: "region", env: "CONDUIT_X_REGION", description: "Optional region", secret: false, required: false },
  ],
};

describe("resolveCredentials", () => {
  it("resolves declared fields and ignores everything else in the environment", () => {
    const resolved = resolveCredentials(SPEC, {
      CONDUIT_X_EMAIL: "me@example.test",
      CONDUIT_X_PASSWORD: "hunter2",
      CONDUIT_Y_TOKEN: "another adapter's secret",
      AWS_SECRET_ACCESS_KEY: "unrelated",
    });

    // Cross-adapter leakage is the failure this guards against: an adapter
    // must see exactly the fields it declared and nothing more.
    expect(resolved).toEqual({ email: "me@example.test", password: "hunter2" });
  });

  it("omits optional fields that are absent instead of defining them as undefined", () => {
    const resolved = resolveCredentials(SPEC, {
      CONDUIT_X_EMAIL: "me@example.test",
      CONDUIT_X_PASSWORD: "hunter2",
    });

    expect("region" in resolved).toBe(false);
  });

  it("treats an empty value as missing, so a blank line in .env fails loudly", () => {
    expect(() =>
      resolveCredentials(SPEC, { CONDUIT_X_EMAIL: "me@example.test", CONDUIT_X_PASSWORD: "" }),
    ).toThrow(ConduitError);
  });

  it("names every missing variable at once, not just the first", () => {
    let error: unknown;
    try {
      resolveCredentials(SPEC, {}, "wallapop");
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConduitError);
    expect(error).toMatchObject({ code: "auth_required", adapterId: "wallapop" });
    expect((error as ConduitError).message).toContain("CONDUIT_X_EMAIL");
    expect((error as ConduitError).message).toContain("CONDUIT_X_PASSWORD");
  });

  it("returns a frozen object so a tool cannot mutate the session's credentials", () => {
    const resolved = resolveCredentials(SPEC, {
      CONDUIT_X_EMAIL: "me@example.test",
      CONDUIT_X_PASSWORD: "hunter2",
    });

    expect(Object.isFrozen(resolved)).toBe(true);
  });
});

describe("redact", () => {
  it("masks the fields declared secret and leaves the rest readable", () => {
    const resolved = resolveCredentials(SPEC, {
      CONDUIT_X_EMAIL: "me@example.test",
      CONDUIT_X_PASSWORD: "hunter2",
      CONDUIT_X_REGION: "es",
    });

    expect(redact(SPEC, resolved)).toEqual({
      email: "me@example.test",
      password: "***",
      region: "es",
    });
  });
});
