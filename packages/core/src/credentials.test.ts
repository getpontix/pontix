import { describe, expect, it } from "vitest";
import { PontixError } from "./errors.js";
import { redact, resolveCredentials, type CredentialSpec } from "./credentials.js";

const SPEC: CredentialSpec = {
  fields: [
    { name: "email", env: "PONTIX_X_EMAIL", description: "Account email", secret: false, required: true },
    { name: "password", env: "PONTIX_X_PASSWORD", description: "Account password", secret: true, required: true },
    { name: "region", env: "PONTIX_X_REGION", description: "Optional region", secret: false, required: false },
  ],
};

describe("resolveCredentials", () => {
  it("resolves declared fields and ignores everything else in the environment", () => {
    const resolved = resolveCredentials(SPEC, {
      PONTIX_X_EMAIL: "me@example.test",
      PONTIX_X_PASSWORD: "hunter2",
      PONTIX_Y_TOKEN: "another adapter's secret",
      AWS_SECRET_ACCESS_KEY: "unrelated",
    });

    // Cross-adapter leakage is the failure this guards against: an adapter
    // must see exactly the fields it declared and nothing more.
    expect(resolved).toEqual({ email: "me@example.test", password: "hunter2" });
  });

  it("omits optional fields that are absent instead of defining them as undefined", () => {
    const resolved = resolveCredentials(SPEC, {
      PONTIX_X_EMAIL: "me@example.test",
      PONTIX_X_PASSWORD: "hunter2",
    });

    expect("region" in resolved).toBe(false);
  });

  it("treats an empty value as missing, so a blank line in .env fails loudly", () => {
    expect(() =>
      resolveCredentials(SPEC, { PONTIX_X_EMAIL: "me@example.test", PONTIX_X_PASSWORD: "" }),
    ).toThrow(PontixError);
  });

  it("names every missing variable at once, not just the first", () => {
    let error: unknown;
    try {
      resolveCredentials(SPEC, {}, "wallapop");
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(PontixError);
    expect(error).toMatchObject({ code: "auth_required", adapterId: "wallapop" });
    expect((error as PontixError).message).toContain("PONTIX_X_EMAIL");
    expect((error as PontixError).message).toContain("PONTIX_X_PASSWORD");
  });

  it("does not fall back to a variable still spelled with the old CONDUIT_ prefix", () => {
    // The rename deliberately ships no compatibility shim. A leftover
    // CONDUIT_* value must read as a missing credential that names the new
    // variable, so an operator learns what to rename instead of the old name
    // quietly working forever.
    let error: unknown;
    try {
      resolveCredentials(SPEC, { CONDUIT_X_EMAIL: "me@example.test", CONDUIT_X_PASSWORD: "hunter2" });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(PontixError);
    expect((error as PontixError).message).toContain("PONTIX_X_EMAIL");
    expect((error as PontixError).message).toContain("PONTIX_X_PASSWORD");
    expect((error as PontixError).message).not.toContain("CONDUIT_");
  });

  it("returns a frozen object so a tool cannot mutate the session's credentials", () => {
    const resolved = resolveCredentials(SPEC, {
      PONTIX_X_EMAIL: "me@example.test",
      PONTIX_X_PASSWORD: "hunter2",
    });

    expect(Object.isFrozen(resolved)).toBe(true);
  });
});

describe("redact", () => {
  it("masks the fields declared secret and leaves the rest readable", () => {
    const resolved = resolveCredentials(SPEC, {
      PONTIX_X_EMAIL: "me@example.test",
      PONTIX_X_PASSWORD: "hunter2",
      PONTIX_X_REGION: "es",
    });

    expect(redact(SPEC, resolved)).toEqual({
      email: "me@example.test",
      password: "***",
      region: "es",
    });
  });
});

describe("saying where a missing credential can be set", () => {
  const spec = {
    fields: [
      { name: "password", env: "PONTIX_X_PASSWORD", description: "", secret: true, required: true },
    ],
  };

  it("names the environment file when that is the only source there is", () => {
    expect(() => resolveCredentials(spec, {}, "x")).toThrow(/Set them in the environment file/);
  });

  it("names the panel first when a store is open, because that is where they go now", () => {
    // Listing environment variables at somebody who manages credentials through
    // the panel sends them to edit a file that is deliberately empty. True, and
    // useless — the same failure the store's startup warning exists to avoid.
    const empty = { get: () => undefined };

    expect(() => resolveCredentials(spec, {}, "x", empty)).toThrow(/Set them in the control panel/);
    // And still names the variable, because the environment is still a fallback.
    expect(() => resolveCredentials(spec, {}, "x", empty)).toThrow(/PONTIX_X_PASSWORD/);
  });
});

describe("resolveCredentials for a named account", () => {
  it("refuses an account name that is not one", () => {
    expect(() => resolveCredentials(SPEC, {}, undefined, undefined, "Work")).toThrow(/not an account name/);
    expect(() => resolveCredentials(SPEC, {}, "x", { get: () => "v" }, "a@b")).toThrow(/not an account name/);
  });

  it("reads FIELD__ACCOUNT from the environment and not the unsuffixed name", () => {
    const resolved = resolveCredentials(
      SPEC,
      {
        PONTIX_X_EMAIL: "primary@example.test",
        PONTIX_X_PASSWORD: "primary",
        PONTIX_X_EMAIL__WORK: "work@example.test",
        PONTIX_X_PASSWORD__WORK: "work-pass",
      },
      undefined,
      undefined,
      "work",
    );

    expect(resolved).toEqual({ email: "work@example.test", password: "work-pass" });
  });

  it("does not fall back to the primary account's variables", () => {
    expect(() =>
      resolveCredentials(SPEC, { PONTIX_X_EMAIL: "a", PONTIX_X_PASSWORD: "b" }, undefined, undefined, "work"),
    ).toThrow(/for account "work": PONTIX_X_EMAIL__WORK, PONTIX_X_PASSWORD__WORK/);
  });

  it("asks the store for that account, before the environment", () => {
    const calls: unknown[][] = [];
    const store = {
      get: (...args: unknown[]) => {
        calls.push(args);
        return args[1] === "email" ? "stored@example.test" : undefined;
      },
    };

    const resolved = resolveCredentials(
      SPEC,
      { PONTIX_X_EMAIL__WORK: "env@example.test", PONTIX_X_PASSWORD__WORK: "p" },
      "x",
      store,
      "work",
    );

    expect(resolved).toEqual({ email: "stored@example.test", password: "p" });
    expect(calls[0]).toEqual(["x", "email", "work"]);
  });

  it("asks the store the same two-argument question as before for the primary account", () => {
    const calls: unknown[][] = [];
    const store = {
      get: (...args: unknown[]) => {
        calls.push(args);
        return "v";
      },
    };

    resolveCredentials(SPEC, {}, "x", store);

    expect(calls[0]).toEqual(["x", "email"]);
  });

  it("names the account in the error even though the error carries no secret", () => {
    try {
      resolveCredentials(SPEC, {}, "x", { get: () => undefined }, "work");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(PontixError);
      expect((error as PontixError).message).toContain('account "work"');
    }
  });
});

describe("a connector's server URL field", () => {
  const spec: CredentialSpec = {
    fields: [
      { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", description: "u", secret: false, required: true, kind: "serverUrl" },
      { name: "token", env: "PONTIX_CI_TOKEN", description: "t", secret: true, required: true },
    ],
  };

  it("hands the adapter the normalised address, from the store or the environment", () => {
    const fromEnv = resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "https://CI.example.com/sub", PONTIX_CI_TOKEN: "t" });
    expect(fromEnv["serverUrl"]).toBe("https://ci.example.com/sub/");
    const store = { get: (_module: string, field: string) => (field === "serverUrl" ? "https://nas.local:8443" : "t") };
    expect(resolveCredentials(spec, {}, "ci", store)["serverUrl"]).toBe("https://nas.local:8443/");
  });

  it.each(["http://ci.example.com", "https://user:pw@ci.example.com", "https://ci.example.com/?a=1", "https://ci.example.com/a/../b"])(
    "refuses a stored value of %s before any session is built, without printing it",
    (bad) => {
      const store = { get: (_module: string, field: string) => (field === "serverUrl" ? bad : "t") };
      let message = "";
      try {
        resolveCredentials(spec, {}, "ci", store);
      } catch (error) {
        expect(error).toBeInstanceOf(PontixError);
        message = (error as Error).message;
      }
      expect(message).toContain('"serverUrl"');
      expect(message).not.toContain(bad);
    },
  );

  it("refuses a bad value from the environment the same way", () => {
    expect(() => resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "http://ci.example.com", PONTIX_CI_TOKEN: "t" })).toThrow(PontixError);
  });

  it("leaves every other field alone", () => {
    expect(resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "https://ci.example.com", PONTIX_CI_TOKEN: "http://not-checked" })["token"]).toBe("http://not-checked");
  });
});

describe("a saved sign-in and an address from the environment", () => {
  const spec: CredentialSpec = {
    fields: [
      { name: "serverUrl", env: "PONTIX_CI_SERVER_URL", description: "u", secret: false, required: true, kind: "serverUrl" },
      { name: "token", env: "PONTIX_CI_TOKEN", description: "t", secret: true, required: true, setBy: "login" },
      { name: "label", env: "PONTIX_CI_LABEL", description: "l", secret: false, required: false },
    ],
  };
  const saved = (values: Record<string, string>) => ({ get: (_module: string, field: string) => values[field] });

  it("keeps the saved address with its own saved token when the environment names another address", () => {
    const store = saved({ serverUrl: "https://a.example.com/", token: "for-a", label: "mine" });
    const env = { PONTIX_CI_SERVER_URL: "https://b.example.com", PONTIX_CI_TOKEN: "for-b" };
    expect(resolveCredentials(spec, env, "ci", store)).toEqual({ serverUrl: "https://a.example.com/", token: "for-a", label: "mine" });
  });

  it("never sends the environment's token to a saved address it was not issued for", () => {
    const store = saved({ serverUrl: "https://a.example.com/" });
    let message = "";
    try {
      resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "https://b.example.com", PONTIX_CI_TOKEN: "for-b" }, "ci", store);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("PONTIX_CI_TOKEN");
    expect(message).toContain("sign in again");
    expect(message).not.toContain("for-b");
    expect(message).not.toContain("example.com");
  });

  it("holds a named account to the same rule", () => {
    const store = { get: (_module: string, field: string, account?: string) => (account === "work" && field === "serverUrl" ? "https://a.example.com/" : undefined) };
    const env = { PONTIX_CI_SERVER_URL__WORK: "https://b.example.com", PONTIX_CI_TOKEN__WORK: "for-b" };
    expect(() => resolveCredentials(spec, env, "ci", store, "work")).toThrow(/sign in again/);
  });

  it("uses the environment's token with a saved address that is the same, or when the environment names none", () => {
    const store = saved({ serverUrl: "https://a.example.com/" });
    expect(resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "https://A.example.com", PONTIX_CI_TOKEN: "t" }, "ci", store)["token"]).toBe("t");
    expect(resolveCredentials(spec, { PONTIX_CI_TOKEN: "t" }, "ci", store)["token"]).toBe("t");
  });

  it("uses the saved token when the environment names the same address, however it is written", () => {
    const store = saved({ serverUrl: "https://a.example.com/", token: "for-a" });
    expect(resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "https://A.example.com" }, "ci", store)["token"]).toBe("for-a");
  });

  it("uses a saved token when no address is saved", () => {
    expect(resolveCredentials(spec, { PONTIX_CI_SERVER_URL: "https://b.example.com" }, "ci", saved({ token: "t" }))["token"]).toBe("t");
  });
});
