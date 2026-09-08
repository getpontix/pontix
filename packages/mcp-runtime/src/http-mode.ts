/**
 * Whether an HTTP hub is allowed to listen, decided before anything binds.
 *
 * Its own module because the rule worth testing is a refusal, and a refusal is
 * only testable if it can be reached without starting a server.
 *
 * The rule: **an HTTP hub reachable from a network must have a token.** Over
 * stdio the parent process is the boundary — a client spawned conduit, so it
 * already has the operator's trust. Over HTTP there is no parent: anything that
 * can reach the port can call `mercadona_list_orders`, and that is somebody's
 * order history. Loopback keeps the operating system as the boundary; anything
 * wider has to prove who is asking.
 */
export interface HttpMode {
  readonly host: string;
  readonly port: number;
  /** Absent only on loopback, where the operating system is the boundary. */
  readonly token?: string;
}

export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/** The minimum that is not trivially guessable at network speed. */
const MIN_TOKEN_LENGTH = 24;

export function resolveHttpMode(input: {
  readonly host: string;
  readonly port: number;
  readonly token: string | undefined;
}): HttpMode {
  const token = input.token?.trim() ?? "";

  if (token === "") {
    if (!isLoopback(input.host)) {
      throw new Error(
        `Refusing to serve MCP over HTTP on ${input.host} with no token. Set CONDUIT_HTTP_TOKEN, ` +
          "or bind to 127.0.0.1. Anything that can reach this port can read the accounts these " +
          "connectors are logged into.",
      );
    }
    return { host: input.host, port: input.port };
  }

  if (token.length < MIN_TOKEN_LENGTH) {
    // Rejected rather than accepted-with-a-warning: a short token on a homelab
    // address is worse than no token, because it reads as protection.
    throw new Error(
      `CONDUIT_HTTP_TOKEN must be at least ${MIN_TOKEN_LENGTH} characters. ` +
        "Generate one with: openssl rand -hex 32",
    );
  }

  return { host: input.host, port: input.port, token };
}
