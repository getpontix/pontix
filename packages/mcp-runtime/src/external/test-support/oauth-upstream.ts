import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startHttpUpstream, type HttpUpstream, type ReceivedRequest } from "./http-upstream.js";

/**
 * An OAuth-protected MCP server and its authorization server, on two origins
 * (as in real life, so a header meant for one can be seen not to reach the
 * other). The MCP endpoint answers 401 with a `WWW-Authenticate` that points at
 * its resource metadata unless the bearer token is the one currently valid.
 *
 * The authorization server rotates refresh tokens the way Notion does: using
 * one makes it the only valid one, and presenting an old one again is
 * `invalid_grant` and revokes the grant (`revoked`).
 */

export interface TokenCall {
  readonly headers: IncomingHttpHeaders;
  readonly form: URLSearchParams;
}

export interface OAuthUpstreamOptions {
  /** The access token the MCP endpoint accepts at the start. */
  readonly accessToken?: string;
  /** The refresh token the authorization server accepts at the start. */
  readonly refreshToken?: string;
  /** A refresh answers without a new refresh token. */
  readonly omitRefreshToken?: boolean;
  /** Every refresh is refused with this OAuth error. */
  readonly refuse?: "invalid_grant";
  /** Every call to the token endpoint is a redirect to here. */
  readonly tokenRedirect?: string;
  /** Holds each refresh this long, so concurrent requests overlap. */
  readonly refreshDelayMs?: number;
  /** The token endpoint is down. */
  readonly tokenStatus?: number;
  /** The MCP endpoint keeps answering 401, even to a freshly issued token. */
  readonly alwaysUnauthorized?: boolean;
}

export interface OAuthUpstream {
  readonly mcp: HttpUpstream;
  readonly authOrigin: string;
  readonly tokenCalls: TokenCall[];
  /** Every request the authorization server received, metadata included. */
  readonly authRequests: ReceivedRequest[];
  /** The access token the MCP endpoint accepts now. */
  readonly currentAccessToken: () => string;
  readonly currentRefreshToken: () => string;
  readonly revoked: () => boolean;
  /** The MCP endpoint stops accepting the access token it issued, as when it expires. */
  readonly expireAccessToken: () => void;
  /** The grant is revoked: every refresh is `invalid_grant` from now on. */
  readonly revokeGrant: () => void;
  /** From now on the token endpoint answers this status (or works again, with `undefined`). */
  readonly breakTokenEndpoint: (status: number | undefined) => void;
  readonly close: () => Promise<void>;
}

export async function startOAuthUpstream(options: OAuthUpstreamOptions = {}): Promise<OAuthUpstream> {
  let accessToken = options.accessToken ?? "at-0";
  let refreshToken = options.refreshToken ?? "rt-0";
  let issued = 0;
  let revoked = false;
  let tokenStatus = options.tokenStatus;
  const tokenCalls: TokenCall[] = [];
  const authRequests: ReceivedRequest[] = [];

  const authServer: Server = createServer((req, res) => {
    authRequests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url?.startsWith("/.well-known/")) {
      if (req.url.includes("oauth-authorization-server")) {
        json(200, {
          issuer: authOrigin,
          authorization_endpoint: `${authOrigin}/authorize`,
          token_endpoint: `${authOrigin}/token`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
        });
      } else json(404, {});
      return;
    }
    if (req.url !== "/token" || req.method !== "POST") return json(404, {});
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      tokenCalls.push({ headers: req.headers, form });
      const answer = (): void => {
        if (options.tokenRedirect !== undefined) {
          res.writeHead(302, { location: options.tokenRedirect });
          res.end();
          return;
        }
        if (tokenStatus !== undefined) return json(tokenStatus, { error: "temporarily_unavailable" });
        if (options.refuse === "invalid_grant") return json(400, { error: "invalid_grant", error_description: "revoked" });
        if (form.get("grant_type") !== "refresh_token") return json(400, { error: "unsupported_grant_type" });
        if (revoked || form.get("refresh_token") !== refreshToken) {
          // A replayed refresh token revokes the grant, as Notion's does.
          revoked = true;
          return json(400, { error: "invalid_grant", error_description: "replayed" });
        }
        issued += 1;
        accessToken = `at-${issued}`;
        if (options.omitRefreshToken !== true) refreshToken = `rt-${issued}`;
        json(200, {
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 3600,
          ...(options.omitRefreshToken === true ? {} : { refresh_token: refreshToken }),
        });
      };
      if (options.refreshDelayMs === undefined) answer();
      else setTimeout(answer, options.refreshDelayMs);
    });
  });
  await new Promise<void>((resolve) => authServer.listen(0, "127.0.0.1", resolve));
  const authOrigin = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;

  const mcp = await startHttpUpstream({
    intercept: (req, res, origin) => {
      if (req.url?.startsWith("/.well-known/oauth-protected-resource")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ resource: `${origin}/mcp`, authorization_servers: [authOrigin] }));
        return true;
      }
      if (req.url === "/mcp" && (options.alwaysUnauthorized === true || req.headers.authorization !== `Bearer ${accessToken}`)) {
        res.writeHead(401, {
          "content-type": "text/plain",
          "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
        });
        res.end("unauthorized");
        return true;
      }
      return false;
    },
  });

  return {
    mcp,
    authOrigin,
    tokenCalls,
    authRequests,
    currentAccessToken: () => accessToken,
    currentRefreshToken: () => refreshToken,
    revoked: () => revoked,
    expireAccessToken: () => {
      accessToken = `expired-${issued}`;
    },
    breakTokenEndpoint: (status) => {
      tokenStatus = status;
    },
    revokeGrant: () => {
      revoked = true;
    },
    close: async () => {
      await mcp.close();
      await new Promise<void>((resolve) => {
        authServer.closeAllConnections();
        authServer.close(() => resolve());
      });
    },
  };
}
