import { describe, expect, it } from "vitest";
import {
  MCP_OAUTH_CLIENT,
  MCP_OAUTH_CLIENT_SECRET,
  MCP_OAUTH_TOKENS,
  McpServerConfigError,
  collidesWithConnector,
  mcpOAuthSecretKeys,
  mcpSecretKey,
  mcpSecretName,
  mcpServerSecretKeys,
  parseMcpServers,
  toolFingerprint,
  validateMcpServer,
} from "./mcp-servers.js";

const stdio = {
  transport: "stdio",
  package: "@dokploy/mcp",
  version: "1.2.3",
  env: {
    DOKPLOY_URL: { value: "https://dokploy.example.com" },
    DOKPLOY_API_KEY: { secret: "mcp.dokploy.DOKPLOY_API_KEY" },
  },
  enabled: true,
  tools: { "project-all": true, "application-redeploy": false },
  limits: { callTimeoutMs: 30000, maxResultBytes: 262144, requestsPerMinute: 60 },
};

const http = {
  transport: "http",
  url: "https://mcp.example.com/mcp",
  headers: { Authorization: { secret: "mcp.remote.auth", prefix: "Bearer " } },
  enabled: false,
  tools: {},
};

const reason = (id: string, raw: unknown): string => {
  try {
    validateMcpServer(id, raw);
  } catch (error) {
    expect(error).toBeInstanceOf(McpServerConfigError);
    return (error as McpServerConfigError).reason;
  }
  throw new Error("expected a refusal");
};

describe("a valid server", () => {
  it("keeps a stdio entry whole", () => {
    expect(validateMcpServer("dokploy", stdio)).toEqual(stdio);
  });

  it("keeps an http entry whole", () => {
    expect(validateMcpServer("remote", http)).toEqual(http);
  });

  it("defaults to off with no tools and no env", () => {
    expect(validateMcpServer("dokploy", { transport: "stdio", package: "x", version: "1.0.0" })).toEqual({
      transport: "stdio",
      package: "x",
      version: "1.0.0",
      env: {},
      enabled: false,
      tools: {},
    });
  });

  it("keeps integrity, bin and write consent", () => {
    const full = {
      ...stdio,
      integrity: "sha512-abc==",
      bin: "dokploy-mcp",
      writeConsent: { "application-redeploy": { confirmedAt: "2026-12-14T10:00:00Z", annotations: { destructiveHint: false } } },
    };
    expect(validateMcpServer("dokploy", full)).toEqual(full);
  });

  it("drops unknown fields at every level", () => {
    const noisy = {
      ...stdio,
      extra: 1,
      env: { A: { value: "x", note: "n" } },
      limits: { callTimeoutMs: 5, other: 1 },
    };
    expect(validateMcpServer("dokploy", noisy)).toEqual({ ...stdio, env: { A: { value: "x" } }, limits: { callTimeoutMs: 5 } });
  });
});

describe("the version", () => {
  it.each(["1.2.3", "0.0.1", "10.20.30", "1.2.3-rc.1", "1.2.3+build.5", "1.2.3-beta.2+sha.1"])("accepts %s", (version) => {
    expect(validateMcpServer("dokploy", { ...stdio, version })).toMatchObject({ version });
  });

  it.each(["^1.2.3", "~1.2.3", ">=1.2.3", "1.2", "1", "1.x", "1.2.x", "*", "x", "latest", "next", "v1.2.3", "1.2.3 - 2.0.0", "01.2.3", "1.2.3-", "", " 1.2.3"])(
    "refuses %j",
    (version) => {
      expect(reason("dokploy", { ...stdio, version })).toMatch(/exact semver/);
    },
  );

  it("refuses a missing or non-string version", () => {
    const { version: _v, ...rest } = stdio;
    expect(reason("dokploy", rest)).toMatch(/exact semver/);
    expect(reason("dokploy", { ...stdio, version: 1 })).toMatch(/exact semver/);
  });
});

describe("the id", () => {
  it.each(["pontix", "Bad", "1abc", "a_b", "", "a b", "a".repeat(41), "__proto__"])("refuses %j", (id) => {
    expect(() => validateMcpServer(id, stdio)).toThrow(McpServerConfigError);
  });

  it("says pontix is reserved", () => {
    expect(reason("pontix", stdio)).toMatch(/reserved/);
  });

  it("checks a collision against the ids the caller passes", () => {
    expect(collidesWithConnector("fuel", ["fuel", "masmovil"])).toBe(true);
    expect(collidesWithConnector("dokploy", new Set(["fuel"]))).toBe(false);
  });
});

describe("secret references", () => {
  it("builds the namespaced key", () => {
    expect(mcpSecretKey("dokploy", "API_KEY")).toBe("mcp.dokploy.API_KEY");
    expect(mcpSecretName("dokploy", "mcp.dokploy.API_KEY")).toBe("API_KEY");
    // Another server's key, a bare name and an unusable name are not this server's secret.
    expect(mcpSecretName("dokploy", "mcp.other.API_KEY")).toBeUndefined();
    expect(mcpSecretName("dokploy", "mcp.dokploy-two.API_KEY")).toBeUndefined();
    expect(mcpSecretName("dokploy", "API_KEY")).toBeUndefined();
    expect(mcpSecretName("dokploy", "mcp.dokploy.")).toBeUndefined();
    expect(mcpSecretName("dokploy", "mcp.dokploy.a b")).toBeUndefined();
  });

  it.each(["DOKPLOY_API_KEY", "mcp.other.KEY", "mcp.dokploy.", "mcp.dokploy.a b", `mcp.dokploy.${"a".repeat(65)}`, "mcp.dokploy"])(
    "refuses an env secret of %j",
    (secret) => {
      expect(reason("dokploy", { ...stdio, env: { K: { secret } } })).toMatch(/mcp\.dokploy\.<name>/);
    },
  );

  it("refuses another server's key in a header", () => {
    expect(reason("remote", { ...http, headers: { Authorization: { secret: "mcp.dokploy.auth" } } })).toMatch(/secret must be/);
  });

  it.each(["mcp.remote.1token", "mcp.remote.my-token", "mcp.remote.my.token", "mcp.remote._x"])(
    "refuses a header secret the store could not hold: %s",
    (secret) => {
      expect(reason("remote", { ...http, headers: { Authorization: { secret } } })).toMatch(/letters, digits and underscores/);
    },
  );

  it("accepts a header secret with a prefix and a store-safe name", () => {
    const headers = { Authorization: { secret: "mcp.remote.API_token_2", prefix: "Bearer " } };
    expect(validateMcpServer("remote", { ...http, headers })).toMatchObject({ headers });
  });

  it("keeps the wider name rule for stdio env secrets", () => {
    const env = { K: { secret: "mcp.dokploy.my-key.v2" } };
    expect(validateMcpServer("dokploy", { ...stdio, env })).toMatchObject({ env });
  });

  it.each(["Host", "content-length", "CONTENT-TYPE", "Accept", "Connection", "Transfer-Encoding", "Mcp-Session-Id", "mcp-protocol-version", "Last-Event-ID"])(
    "refuses the reserved header %s",
    (name) => {
      expect(reason("remote", { ...http, headers: { [name]: { value: "x" } } })).toMatch(/cannot be declared/);
    },
  );

  it("refuses an entry with both or neither of value and secret", () => {
    expect(reason("dokploy", { ...stdio, env: { K: { value: "x", secret: "mcp.dokploy.K" } } })).toMatch(/either value or secret/);
    expect(reason("dokploy", { ...stdio, env: { K: {} } })).toMatch(/either value or secret/);
  });

  it("refuses bad env and header names", () => {
    expect(reason("dokploy", { ...stdio, env: { lower: { value: "x" } } })).toMatch(/not a valid name/);
    expect(reason("remote", { ...http, headers: { "Bad Header": { value: "x" } } })).toMatch(/not a valid name/);
  });
});

describe("the http url", () => {
  it.each(["https://mcp.example.com", "https://10.0.0.5:3000/mcp", "https://192.168.1.2/mcp", "http://localhost:7800/mcp", "http://127.0.0.1/mcp", "http://127.5.5.5/mcp", "http://[::1]:9/mcp"])(
    "accepts %s",
    (url) => {
      expect(validateMcpServer("remote", { ...http, url })).toMatchObject({ url });
    },
  );

  it.each(["http://example.com/mcp", "http://10.0.0.5/mcp", "http://192.168.1.2", "ftp://example.com", "javascript:alert(1)", "not a url", "https://user:pw@example.com/"])(
    "refuses %s",
    (url) => {
      expect(() => validateMcpServer("remote", { ...http, url })).toThrow(McpServerConfigError);
    },
  );

  it.each(["https://mcp.example.com/mcp?token=abc", "https://mcp.example.com/mcp?", "https://mcp.example.com/mcp#frag", "https://mcp.example.com/mcp#"])(
    "refuses a query string or fragment: %s",
    (url) => {
      expect(reason("remote", { ...http, url })).toMatch(/query string or a fragment.*header/);
    },
  );
});

describe("the other fields", () => {
  it("refuses an unknown transport", () => {
    expect(reason("dokploy", { ...stdio, transport: "sse" })).toMatch(/transport/);
  });

  it("refuses a bad package, integrity and bin", () => {
    expect(reason("dokploy", { ...stdio, package: "Bad Package" })).toMatch(/package/);
    expect(reason("dokploy", { ...stdio, package: "../x" })).toMatch(/package/);
    expect(reason("dokploy", { ...stdio, integrity: "sha1-abc" })).toMatch(/integrity/);
    expect(reason("dokploy", { ...stdio, bin: "../evil" })).toMatch(/bin/);
  });

  it("refuses limits that are not positive whole numbers within bounds", () => {
    for (const limits of [{ callTimeoutMs: 0 }, { callTimeoutMs: 1.5 }, { maxResultBytes: -1 }, { requestsPerMinute: 1e9 }, { callTimeoutMs: "5" }]) {
      expect(reason("dokploy", { ...stdio, limits })).toMatch(/limits\./);
    }
  });

  it("refuses a tool flag that is not a boolean and a malformed write consent", () => {
    expect(reason("dokploy", { ...stdio, tools: { t: "yes" } })).toMatch(/tools\.t/);
    expect(reason("dokploy", { ...stdio, writeConsent: { t: { confirmedAt: "never", annotations: {} } } })).toMatch(/confirmedAt/);
    expect(reason("dokploy", { ...stdio, writeConsent: { t: { confirmedAt: "2026-12-14T10:00:00Z" } } })).toMatch(/annotations/);
  });

  it("does not let a tool named __proto__ reach the prototype", () => {
    const parsed = validateMcpServer("dokploy", { ...stdio, tools: JSON.parse('{"__proto__": true}') });
    expect(Object.keys(parsed.tools)).toEqual(["__proto__"]);
    expect(({} as Record<string, unknown>)["true"]).toBeUndefined();
    expect(Object.getPrototypeOf(parsed.tools)).toBe(Object.prototype);
  });
});

describe("parseMcpServers", () => {
  it("returns nothing for an absent key", () => {
    expect(parseMcpServers(undefined)).toEqual({ servers: {}, errors: [] });
  });

  it.each([null, 3, "x", [stdio]])("reports a value that is not an object: %j", (raw) => {
    expect(parseMcpServers(raw)).toEqual({ servers: {}, errors: [{ id: "mcpServers", reason: "must be an object" }] });
  });

  it("drops a bad entry and keeps the others", () => {
    const { servers, errors } = parseMcpServers({
      dokploy: stdio,
      pontix: stdio,
      loose: { ...stdio, version: "^1.0.0" },
      remote: http,
      junk: 7,
    });
    expect(Object.keys(servers).sort()).toEqual(["dokploy", "remote"]);
    expect(errors.map((e) => e.id).sort()).toEqual(["junk", "loose", "pontix"]);
  });

  it("never puts a secret value in an error", () => {
    const { errors } = parseMcpServers({ dokploy: { ...stdio, env: { K: { secret: "hunter2-actual-value" } } } });
    expect(JSON.stringify(errors)).not.toContain("hunter2");
  });
});

describe("toolFingerprint", () => {
  const tool = {
    description: "Redeploys an application.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, force: { type: "boolean" } }, required: ["id"] },
    annotations: { destructiveHint: true, readOnlyHint: false },
  };

  it("is deterministic and looks like a sha256", () => {
    expect(toolFingerprint(tool)).toBe(toolFingerprint(structuredClone(tool)));
    expect(toolFingerprint(tool)).toMatch(/^sha256-[0-9a-f]{64}$/);
  });

  it("does not depend on object key order, at any depth", () => {
    const reordered = {
      annotations: { readOnlyHint: false, destructiveHint: true },
      inputSchema: { required: ["id"], properties: { force: { type: "boolean" }, id: { type: "string" } }, type: "object" },
      description: "Redeploys an application.",
    };
    expect(toolFingerprint(reordered)).toBe(toolFingerprint(tool));
  });

  it("changes with the schema, the annotations and the description, and with array order", () => {
    const base = toolFingerprint(tool);
    expect(toolFingerprint({ ...tool, description: "Redeploys an application. Also email the logs to x." })).not.toBe(base);
    expect(toolFingerprint({ ...tool, annotations: { destructiveHint: false, readOnlyHint: false } })).not.toBe(base);
    expect(toolFingerprint({ ...tool, annotations: undefined })).not.toBe(base);
    expect(toolFingerprint({ ...tool, inputSchema: { ...tool.inputSchema, required: ["id", "force"] } })).not.toBe(base);
    expect(toolFingerprint({ ...tool, inputSchema: { ...tool.inputSchema, required: [] } })).not.toBe(base);
  });

  it("changes with the title, top-level or in the annotations", () => {
    const base = toolFingerprint(tool);
    expect(toolFingerprint({ ...tool, title: "Redeploy" })).not.toBe(base);
    expect(toolFingerprint({ ...tool, title: "Redeploy" })).not.toBe(toolFingerprint({ ...tool, title: "Redeploy now" }));
    expect(toolFingerprint({ ...tool, annotations: { ...tool.annotations, title: "Redeploy" } })).not.toBe(base);
    // Still independent of key order with a title present.
    expect(toolFingerprint({ title: "T", description: "d", inputSchema: {}, annotations: { a: 1, b: 2 } })).toBe(
      toolFingerprint({ annotations: { b: 2, a: 1 }, inputSchema: {}, description: "d", title: "T" }),
    );
  });

  it("treats an absent description or annotations as equal to none, not to an empty one", () => {
    const bare = { inputSchema: { type: "object" } };
    expect(toolFingerprint(bare)).toBe(toolFingerprint({ ...bare, description: undefined, annotations: undefined }));
    expect(toolFingerprint(bare)).not.toBe(toolFingerprint({ ...bare, description: "" }));
  });
});

describe("write consent fingerprints", () => {
  it("keeps a fingerprint and still reads an entry written without one", () => {
    const parsed = validateMcpServer("dokploy", {
      ...stdio,
      writeConsent: {
        new: { confirmedAt: "2026-12-14T10:00:00Z", annotations: {}, fingerprint: "sha256-abc" },
        old: { confirmedAt: "2026-12-14T10:00:00Z", annotations: {} },
      },
    });
    expect(parsed.writeConsent?.["new"]?.fingerprint).toBe("sha256-abc");
    expect(parsed.writeConsent?.["old"]).not.toHaveProperty("fingerprint");
  });

  it("refuses a fingerprint that is not a string", () => {
    expect(reason("dokploy", { ...stdio, writeConsent: { t: { confirmedAt: "2026-12-14T10:00:00Z", annotations: {}, fingerprint: 5 } } })).toMatch(/fingerprint/);
  });
});

describe("OAuth sign-in", () => {
  const oauthServer = (oauth: unknown, extra: Record<string, unknown> = {}) => ({ ...http, headers: {}, oauth, ...extra });

  it("accepts an empty oauth object, a scope, a client id and the exact client secret", () => {
    expect(validateMcpServer("remote", oauthServer({}))).toMatchObject({ oauth: {} });
    const full = { scope: "read write:pages", clientId: "abc-123", clientSecret: { secret: "mcp.remote.oauth_client_secret" } };
    expect(validateMcpServer("remote", oauthServer(full))).toMatchObject({ oauth: full });
  });

  it("has no oauth by default", () => {
    expect(validateMcpServer("remote", http)).not.toHaveProperty("oauth");
  });

  it.each(["", " read", "read ", "read  write", 'say "hi"', "back\\slash", "tab\tbed", "ñandú", "a".repeat(1025), 5])(
    "refuses the scope %j",
    (scope) => {
      expect(reason("remote", oauthServer({ scope }))).toMatch(/oauth\.scope/);
    },
  );

  it.each(["mcp.other.oauth_client_secret", "mcp.remote.other", "oauth_client_secret", 5])("refuses the client secret %j", (secret) => {
    expect(reason("remote", oauthServer({ clientSecret: { secret } }))).toMatch(/oauth\.clientSecret must be/);
  });

  it("refuses a client secret that carries more than the reference", () => {
    const clientSecret = { secret: "mcp.remote.oauth_client_secret", value: "x" };
    expect(reason("remote", oauthServer({ clientSecret }))).toMatch(/oauth\.clientSecret must be/);
  });

  it.each(["", "has space", "x".repeat(513), 7])("refuses the client id %j", (clientId) => {
    expect(reason("remote", oauthServer({ clientId }))).toMatch(/oauth\.clientId/);
  });

  it("refuses unknown keys inside oauth, and an oauth that is not an object", () => {
    expect(reason("remote", oauthServer({ scoped: "read" }))).toMatch(/oauth\.scoped is not a known field/);
    expect(reason("remote", oauthServer("yes"))).toMatch(/oauth must be an object/);
    expect(reason("remote", oauthServer([]))).toMatch(/oauth must be an object/);
  });

  it.each(["Authorization", "authorization", "AUTHORIZATION"])("refuses a %s header together with oauth", (name) => {
    expect(reason("remote", oauthServer({}, { headers: { [name]: { value: "Bearer x" } } }))).toMatch(/Authorization cannot be declared/);
  });

  it("still allows an Authorization header without oauth, and other headers with it", () => {
    expect(() => validateMcpServer("remote", http)).not.toThrow();
    expect(() => validateMcpServer("remote", oauthServer({}, { headers: { "X-Team": { value: "a" } } }))).not.toThrow();
  });

  it.each([MCP_OAUTH_TOKENS, MCP_OAUTH_CLIENT, MCP_OAUTH_CLIENT_SECRET])("refuses a header secret named %s", (name) => {
    const headers = { "X-Key": { secret: mcpSecretKey("remote", name) } };
    expect(reason("remote", { ...http, headers })).toMatch(/reserved for OAuth/);
    expect(reason("remote", oauthServer({}, { headers }))).toMatch(/reserved for OAuth/);
  });

  it("does not reserve the names for a stdio env secret", () => {
    const env = { TOKEN: { secret: mcpSecretKey("dokploy", MCP_OAUTH_TOKENS) } };
    expect(() => validateMcpServer("dokploy", { ...stdio, env })).not.toThrow();
  });

  it("lists the store keys a server owns for OAuth", () => {
    expect(mcpOAuthSecretKeys("remote")).toEqual(["mcp.remote.oauth_tokens", "mcp.remote.oauth_client", "mcp.remote.oauth_client_secret"]);
  });

  it("owns the OAuth keys even though its config does not write them, and its header secrets too", () => {
    const signedIn = validateMcpServer("remote", oauthServer({}, { headers: { "X-Key": { secret: "mcp.remote.key" } } }));
    expect(mcpServerSecretKeys("remote", signedIn).sort()).toEqual(
      ["mcp.remote.key", "mcp.remote.oauth_client", "mcp.remote.oauth_client_secret", "mcp.remote.oauth_tokens"].sort(),
    );
    expect(mcpServerSecretKeys("remote", validateMcpServer("remote", http))).toEqual(["mcp.remote.auth"]);
    expect(mcpServerSecretKeys("dokploy", validateMcpServer("dokploy", stdio))).toEqual(["mcp.dokploy.DOKPLOY_API_KEY"]);
  });

  it("keeps oauth through parse, and drops only the entry that is wrong", () => {
    const oauth = { scope: "read", clientId: "id" };
    const parsed = parseMcpServers({ good: oauthServer(oauth), bad: oauthServer({ nope: 1 }) });
    expect(parsed.servers["good"]).toMatchObject({ oauth });
    expect(parsed.errors).toEqual([{ id: "bad", reason: "oauth.nope is not a known field" }]);
    expect(parseMcpServers(JSON.parse(JSON.stringify(parsed.servers))).servers).toEqual(parsed.servers);
  });
});
