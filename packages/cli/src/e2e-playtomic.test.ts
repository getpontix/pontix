import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * End-to-end proof of the *proactive* half of the authentication lifecycle,
 * which nothing else exercises against a running server.
 *
 * The stub issues a login token already inside the renewal skew, and its data
 * endpoint accepts **only** the renewed one. That alone does not prove renewal
 * happened *first*: `HttpClient` recovers from a 401 once for every adapter, so
 * a stale token would also end up succeeding on a retry. What separates the two
 * is whether a stale token ever reached the data endpoint at all, so the stub
 * records the token on every request and the test asserts none carried it.
 */

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../dist/index.js");

let upstream: Server;
let baseUrl: string;
let client: Client | undefined;
/** Transports are tracked separately: a handshake that rejects never sets `client`. */
const transports: StdioClientTransport[] = [];

interface Hit {
  readonly path: string;
  readonly token: string | undefined;
  readonly userId: string | null;
  readonly tenantId: string | null;
  readonly rejected: boolean;
}
let hits: Hit[] = [];

function startUpstream(): Promise<void> {
  hits = [];
  upstream = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const token = request.headers.authorization?.replace(/^Bearer /, "");
    const send = (status: number, body: unknown): void => {
      hits.push({
        path: url.pathname,
        token,
        userId: url.searchParams.get("user_id"),
        tenantId: url.searchParams.get("tenant_id"),
        rejected: status === 401,
      });
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };

    if (url.pathname === "/v3/auth/login") {
      // Twenty seconds out, inside core's thirty-second renewal skew: usable
      // upstream, but not worth risking, so core must renew before spending it.
      send(200, {
        access_token: "access-stale",
        refresh_token: "refresh-1",
        access_expiration: new Date(Date.now() + 20_000).toISOString(),
        user: { id: "player-42" },
      });
      return;
    }

    if (url.pathname === "/v3/auth/token") {
      send(200, {
        access_token: "access-fresh",
        refresh_token: "refresh-2",
        access_expiration: new Date(Date.now() + 3_600_000).toISOString(),
      });
      return;
    }

    // Only the renewed token opens the data endpoints.
    if (request.headers.authorization !== "Bearer access-fresh") {
      send(401, { detail: "unauthorized" });
      return;
    }

    if (url.pathname === "/v2/users/me") {
      send(200, { user_id: "player-42", full_name: "Someone Example", gender: "MALE" });
      return;
    }

    if (url.pathname === "/v1/matches") {
      send(200, [
        {
          // Shaped like a real match, captured 2026-09-08: the court name is
          // flat, there is no `resource` object, and the players live inside
          // `teams` rather than in a list of their own.
          match_id: "m-1",
          start_date: "2026-09-12T19:00:00",
          sport_id: "PADEL",
          tenant_name: "Padel Indoor Centre",
          resource_name: "Court 3",
          teams: [
            { players: [{ user_id: "a", name: "Someone Else", level_value: 3.1 }] },
            // The account holder, whom a roster must never report back.
            { players: [{ user_id: "player-42", name: "The Operator", level_value: 2.5 }] },
          ],
        },
      ]);
      return;
    }

    send(404, { detail: "not found" });
  });

  return new Promise((ready) => {
    upstream.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
      ready();
    });
  });
}

async function serve(options: { args?: readonly string[] } = {}): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", "playtomic", ...(options.args ?? [])],
    env: {
      CONDUIT_PLAYTOMIC_EMAIL: "me@example.test",
      CONDUIT_PLAYTOMIC_PASSWORD: "hunter2",
      CONDUIT_PLAYTOMIC_BASE_URL: baseUrl,
      CONDUIT_RATE_LIMIT_RPM: "600",
    },
  });

  transports.push(transport);
  const connected = new Client({ name: "e2e-playtomic", version: "0.0.0" });
  await connected.connect(transport);
  client = connected;
  return connected;
}

beforeEach(startUpstream);

afterEach(async () => {
  await client?.close();
  client = undefined;
  // Closes the child even when the handshake rejected before `client` was set.
  await Promise.all(transports.splice(0).map((transport) => transport.close()));
  await new Promise((closed) => upstream.close(closed));
});

describe("conduit serve playtomic", () => {
  it("renews the token before spending it, and only then reaches the data endpoint", async () => {
    const connected = await serve();

    const result = await connected.callTool({ name: "playtomic_get_player", arguments: {} });
    const [block] = result.content as Array<{ type: string; text: string }>;

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(block?.text ?? "{}")).toMatchObject({
      id: "player-42",
      displayName: "Someone Example",
    });
    // The renewal happened, once rather than per request.
    expect(hits.filter((hit) => hit.path === "/v3/auth/token")).toHaveLength(1);
    expect(hits.filter((hit) => hit.path === "/v3/auth/login")).toHaveLength(1);
    // And this is what makes it *proactive*: the stale token never went out, so
    // nothing was recovered from a rejection. A reactive fallback would have
    // spent it once and been refused.
    const data = hits.filter((hit) => hit.path.startsWith("/v2/"));
    expect(data.length).toBeGreaterThan(0);
    expect(data.map((hit) => hit.token)).not.toContain("access-stale");
    expect(data.filter((hit) => hit.rejected)).toHaveLength(0);
  });

  it("advertises the tools that carry nobody else's data, and leaves out the one that does", async () => {
    // `list_match_players` returns three other people's names and levels, so
    // it is declared and stays unregistered until the operator opts in. The
    // everyday question — when and where do I play — must not cost that
    // decision, which is why it is a separate tool.
    const connected = await serve();

    const { tools } = await connected.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "conduit_status",
      "playtomic_get_player",
      "playtomic_list_upcoming_matches",
      "playtomic_search_open_matches",
    ]);
  });

  it("never reports the account holder as one of the other players", async () => {
    // Everything behind the third-party gate should be somebody else's data and
    // nothing more. The operator's own name behind an opt-in that exists to
    // protect other people would be the gate covering the wrong thing.
    const connected = await serve({ args: ["--allow-third-party-data"] });

    const result = await connected.callTool({ name: "playtomic_list_match_players", arguments: {} });
    const [block] = result.content as Array<{ type: string; text: string }>;

    expect(result.isError).toBeFalsy();
    expect(block?.text ?? "").toContain("Someone Else");
    expect(block?.text ?? "").not.toContain("The Operator");
  });

  it("scopes a roster to a club when one is named, and to the account otherwise", async () => {
    // One call either way: the service scopes /v1/matches by user_id or by
    // tenant_id, and the tool sends whichever was asked for.
    const connected = await serve({ args: ["--allow-third-party-data"] });

    await connected.callTool({ name: "playtomic_list_match_players", arguments: {} });
    expect(hits.at(-1)?.userId).toBe("player-42");
    expect(hits.at(-1)?.tenantId).toBeNull();

    await connected.callTool({
      name: "playtomic_list_match_players",
      arguments: { venueId: "club-1" },
    });
    expect(hits.at(-1)?.tenantId).toBe("club-1");
    // And no account filter, or a club's matches would be only your own.
    expect(hits.at(-1)?.userId).toBeNull();
  });

  it("filters matches by the user id the login returned, not by anything the model supplied", async () => {
    const connected = await serve();

    const result = await connected.callTool({
      name: "playtomic_list_upcoming_matches",
      arguments: { page: 0, size: 20 },
    });
    const [block] = result.content as Array<{ type: string; text: string }>;

    expect(result.isError).toBeFalsy();
    // The claim is about the request, so assert on the request: the id comes
    // from the login, and no tool input can supply or override it.
    expect(hits.find((hit) => hit.path === "/v1/matches")?.userId).toBe("player-42");
    expect(JSON.parse(block?.text ?? "{}")).toEqual({
      page: 0,
      hasMore: false,
      matches: [
        {
          id: "m-1",
          // Marked as UTC, because that is what this API publishes and an
          // unmarked wall clock is two hours of error a reader cannot detect.
          startsAt: "2026-09-12T19:00:00Z",
          sport: "PADEL",
          venue: "Padel Indoor Centre",
          court: "Court 3",
          playerCount: 2,
        },
      ],
    });
  });
});
