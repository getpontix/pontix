import {
  AuthSession,
  HttpClient,
  defineAdapter,
  defineTool,
  naiveUtcNow,
  type AdapterContext,
  type AdapterSession,
} from "@conduit/core";
import { createAuthFlow, type PlaytomicToken } from "./auth.js";
import {
  ADAPTER_ID,
  getPlayerInput,
  listMatchPlayersInput,
  listUpcomingMatchesInput,
  searchOpenMatchesInput,
  toMatchPage,
  toMatchRosters,
  toPlayer,
} from "./schema.js";

/**
 * Playtomic connector.
 *
 * Playtomic publishes no official API. This adapter talks to the endpoints its
 * own app uses, on behalf of the account holder, read-only and rate limited.
 * They are undocumented and change without notice.
 *
 * It is also the first connector to exercise the *proactive* half of the
 * authentication lifecycle: the login publishes an expiry and the service
 * offers a renewal endpoint, so `@conduit/core` renews before a request fails
 * instead of recovering after one is rejected.
 */

const DEFAULT_BASE_URL = "https://api.app.playtomic.io";

/**
 * Now, as a naive timestamp in the machine's own timezone.
 *
 * The service reports match start times without an offset, so it is speaking
 * local wall-clock time. `toISOString` would send UTC, and every hour of offset
 * would either hide upcoming matches or report started ones as upcoming.
 */


interface PlaytomicSession extends AdapterSession {
  readonly http: HttpClient;
  readonly auth: AuthSession<PlaytomicToken>;
}

const getPlayer = defineTool<PlaytomicSession, typeof getPlayerInput>({
  name: "get_player",
  description:
    "Get the signed-in Playtomic account holder: display name, email and gender. The player's level is published on a different endpoint and is not returned here.",
  descriptions: {
    es: "Obtiene el titular de la cuenta: nombre, correo y género. El nivel del jugador se publica en otro endpoint y no se devuelve aquí.",
  },
  input: getPlayerInput,
  readOnly: true,
  cacheTtlMs: 300_000,
  async execute(session) {
    return toPlayer(await session.http.requestJson<unknown>("/v2/users/me"));
  },
});

const listUpcomingMatches = defineTool<PlaytomicSession, typeof listUpcomingMatchesInput>({
  name: "list_upcoming_matches",
  description:
    "List the signed-in player's upcoming padel matches, soonest first, one page at a time. Returns match id, start time, sport, venue, court and how many players are in.",
  descriptions: {
    es: "Lista tus próximos partidos de pádel, del más cercano al más lejano, por páginas. Devuelve identificador, hora de inicio, deporte, club, pista y cuántos jugadores hay apuntados.",
  },
  input: listUpcomingMatchesInput,
  readOnly: true,
  cacheTtlMs: 120_000,
  async execute(session, input) {
    const { userId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>("/v1/matches", {
      query: {
        user_id: userId,
        sport_id: "PADEL",
        // UTC, measured rather than assumed: a match booked for 18:30 arrives as
        // `16:30:00`, so asking "from now" with a local clock excluded a match
        // ninety minutes away and made the account look empty.
        from_start_date: input.fromDate ?? naiveUtcNow(),
        sort: "start_date,ASC",
        size: input.size,
        page: input.page,
      },
    });
    return toMatchPage(payload, input.page, input.size);
  },
});

/**
 * Who you are playing with, or who is already in a match you might join.
 *
 * One tool for both, because it is one call: the service scopes `/v1/matches`
 * by `user_id` or by `tenant_id`, and the difference is which of those is sent.
 * A club's matches carry strangers rather than the people you booked with,
 * which is a difference in how it feels and not in what it is — either way it
 * is somebody else's name, so either way it is behind the same gate.
 *
 * Separate from `list_upcoming_matches` and `search_open_matches` on purpose:
 * those answer "do I play today" and "is there a court free", carry nobody's
 * name, and work without the operator opting into anything. Folding them
 * together would make an everyday question cost the sensitive decision.
 *
 * The account holder is never in the result, whichever scope was asked for.
 */
const listMatchPlayers = defineTool<PlaytomicSession, typeof listMatchPlayersInput>({
  name: "list_match_players",
  description:
    "See who is signed up to matches: your own upcoming ones, or a club's if you name it. Returns each player's name and level. Returns other people's data — the account holder is never included, and no one's contact details ever are.",
  descriptions: {
    es: "Muestra quién está apuntado a los partidos: los tuyos, o los de un club si lo indicas. Devuelve el nombre y el nivel de cada jugador. Devuelve datos de otras personas — el titular de la cuenta nunca aparece, y los datos de contacto de nadie tampoco.",
  },
  input: listMatchPlayersInput,
  readOnly: true,
  thirdPartyData: ["names", "levels", "preferred positions"],
  cacheTtlMs: 120_000,
  async execute(session, input) {
    const { userId } = await session.auth.token();
    const payload = await session.http.requestJson<unknown>("/v1/matches", {
      query: {
        // One scope or the other; the route answers 400 with neither.
        ...(input.venueId === undefined ? { user_id: userId } : { tenant_id: input.venueId }),
        sport_id: "PADEL",
        from_start_date: naiveUtcNow(),
        sort: "start_date,ASC",
        size: 50,
        page: 0,
      },
    });
    return { matches: toMatchRosters(payload, userId, input.matchId) };
  },
});

/**
 * Matches at a club, with room to join.
 *
 * Carries no names: the same match shape as your own matches, so what a caller
 * learns is when, where and how many places are taken. That is why this tool
 * needs no opt-in.
 *
 * A club is required, and that is the service's rule rather than ours: this
 * route answers 400 without either a `user_id` or a `tenant_id`, and a search
 * across every public match on the platform would be meaningless. Measured
 * 2026-09-08, along with `visibility`, which the captured collection sends and
 * the service now rejects outright.
 */
const searchOpenMatches = defineTool<PlaytomicSession, typeof searchOpenMatchesInput>({
  name: "search_open_matches",
  description:
    "Find padel matches at a club, soonest first. Needs the club's Playtomic id. Returns start time, venue, court and how many players are already in — never who they are.",
  descriptions: {
    es: "Busca partidos de pádel en un club, del más cercano al más lejano. Necesita el identificador del club en Playtomic. Devuelve hora de inicio, club, pista y cuántos jugadores hay ya apuntados — nunca quiénes son.",
  },
  input: searchOpenMatchesInput,
  readOnly: true,
  cacheTtlMs: 60_000,
  async execute(session, input) {
    const payload = await session.http.requestJson<unknown>("/v1/matches", {
      query: {
        tenant_id: input.venueId,
        sport_id: "PADEL",
        from_start_date: input.fromDate ?? naiveUtcNow(),
        ...(input.toDate === undefined ? {} : { to_start_date: input.toDate }),
        sort: "start_date,ASC",
        size: input.size,
        page: input.page,
      },
    });
    return toMatchPage(payload, input.page, input.size);
  },
});

export default defineAdapter<PlaytomicSession>({
  id: ADAPTER_ID,
  displayName: "Playtomic",
  homepage: "https://playtomic.io",
  sourceKind: "private_api",
  category: "sport",
  // Every field name below was confirmed by a capture run against a live
  // account with a real booked match.
  verifiedAt: "2026-09-08",
  credentials: {
    fields: [
      {
        name: "email",
        env: "CONDUIT_PLAYTOMIC_EMAIL",
        description: "Email of your own Playtomic account",
        secret: false,
        required: true,
      },
      {
        name: "password",
        env: "CONDUIT_PLAYTOMIC_PASSWORD",
        description: "Password of your own Playtomic account",
        secret: true,
        required: true,
      },
      {
        // Declared rather than read from process.env, because an adapter must
        // only see the environment it asked for. Exists so the connector can be
        // driven against a stub, which is where its tests point it.
        name: "baseUrl",
        env: "CONDUIT_PLAYTOMIC_BASE_URL",
        description:
          "Override the API base URL. Testing only — it decides which host your credentials are sent to.",
        secret: false,
        required: false,
      },
    ],
  },
  tools: [getPlayer, listUpcomingMatches, listMatchPlayers, searchOpenMatches],

  async createSession(context: AdapterContext): Promise<PlaytomicSession> {
    const shared = {
      baseUrl: context.credentials["baseUrl"] ?? DEFAULT_BASE_URL,
      adapterId: ADAPTER_ID,
      limiter: context.limiter,
      logger: context.logger,
      defaultHeaders: { accept: "application/json" },
    } as const;

    // Two clients, one limiter. The auth client carries no session — obtaining
    // a token cannot require one — but it is rate limited all the same.
    const auth = new AuthSession(createAuthFlow(new HttpClient(shared)), context, ADAPTER_ID);
    const http = new HttpClient({ ...shared, auth });

    return {
      http,
      auth,
      async healthcheck(): Promise<void> {
        // Proves the credentials work. Deliberately unparsed: a shape change
        // should surface from a tool the user called, not as a server that
        // refuses to start.
        await auth.token();
        await http.request("/v2/users/me");
      },
      async close(): Promise<void> {
        // No persistent connection to release.
      },
    };
  },
});
