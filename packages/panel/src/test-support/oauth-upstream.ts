import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A remote MCP server and its authorization server on one loopback origin, for
 * the panel's tests of signing in. The MCP endpoint answers 401 (pointing at its
 * resource metadata) to every request; the
 * authorization server offers dynamic registration unless told not to, and
 * checks PKCE, the redirect URI, the client and `resource` when a code is
 * redeemed. A test plays the browser with `authorize`.
 */

export interface OAuthUpstreamOptions {
  /** No `registration_endpoint` in the metadata. */
  readonly noRegistration?: boolean;
  /** The registration endpoint refuses. */
  readonly registrationFails?: boolean;
  /** The path of the `resource` the protected resource metadata declares ("" is the origin itself), when it is not `/mcp`. */
  readonly resourcePath?: string;
  /** Each token call is held this long. */
  readonly tokenDelayMs?: number;
  /** The metadata says authorization responses carry `iss`. */
  readonly issRequired?: boolean;
  /** The issuer the metadata claims, when it is not this origin. */
  readonly issuer?: string;
}

export interface Call {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

export interface OAuthUpstream {
  readonly origin: string;
  readonly mcpUrl: string;
  /** Every request, in order. */
  readonly calls: Call[];
  readonly registrations: Array<Record<string, unknown>>;
  readonly tokenCalls: URLSearchParams[];
  /** The browser's part: opens the authorization address and returns the code the redirect would carry. */
  readonly authorize: (authorizationUrl: string) => string;
  readonly close: () => Promise<void>;
}

export const ISSUED = { accessToken: "at-issued-1", refreshToken: "rt-issued-1" } as const;

export async function startOAuthUpstream(options: OAuthUpstreamOptions = {}): Promise<OAuthUpstream> {
  const calls: Call[] = [];
  const registrations: Array<Record<string, unknown>> = [];
  const tokenCalls: URLSearchParams[] = [];
  const clients = new Map<string, string>();
  const codes = new Map<string, { challenge: string; clientId: string; redirectUri: string; resource: string | null }>();

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      calls.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      const json = (status: number, value: unknown): void => {
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      };
      const url = req.url ?? "";
      if (url.startsWith("/.well-known/oauth-protected-resource")) {
        return json(200, { resource: `${origin}${options.resourcePath ?? "/mcp"}`, authorization_servers: [origin] });
      }
      if (url.startsWith("/.well-known/oauth-authorization-server")) {
        return json(200, {
          issuer: options.issuer ?? origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          ...(options.noRegistration === true ? {} : { registration_endpoint: `${origin}/register` }),
          ...(options.issRequired === true ? { authorization_response_iss_parameter_supported: true } : {}),
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        });
      }
      if (url === "/register" && req.method === "POST") {
        if (options.registrationFails === true) return json(400, { error: "invalid_client_metadata" });
        const metadata = JSON.parse(body) as Record<string, unknown>;
        registrations.push(metadata);
        const clientId = `client-${clients.size + 1}`;
        clients.set(clientId, "registered");
        return json(201, { ...metadata, client_id: clientId });
      }
      if (url === "/token" && req.method === "POST") {
        const form = new URLSearchParams(body);
        tokenCalls.push(form);
        const code = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const ok =
          code !== undefined &&
          form.get("grant_type") === "authorization_code" &&
          createHash("sha256").update(verifier).digest("base64url") === code.challenge &&
          form.get("client_id") === code.clientId &&
          form.get("redirect_uri") === code.redirectUri &&
          form.get("resource") === code.resource;
        const answer = (): void => {
          if (!ok) return json(400, { error: "invalid_grant" });
          json(200, {
            access_token: ISSUED.accessToken,
            token_type: "Bearer",
            refresh_token: ISSUED.refreshToken,
            expires_in: 3600,
            scope: "read",
          });
        };
        if (options.tokenDelayMs === undefined) answer();
        else setTimeout(answer, options.tokenDelayMs);
        return;
      }
      if (url === "/mcp") {
        res
          .writeHead(401, {
            "content-type": "text/plain",
            "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
          })
          .end("unauthorized");
        return;
      }
      json(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    mcpUrl: `${origin}/mcp`,
    calls,
    registrations,
    tokenCalls,
    authorize: (authorizationUrl) => {
      const url = new URL(authorizationUrl);
      const code = randomBytes(12).toString("hex");
      codes.set(code, {
        challenge: url.searchParams.get("code_challenge") ?? "",
        clientId: url.searchParams.get("client_id") ?? "",
        redirectUri: url.searchParams.get("redirect_uri") ?? "",
        resource: url.searchParams.get("resource"),
      });
      return code;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
