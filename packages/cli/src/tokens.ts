import { ApiTokenStore, type ApiTokenScope, type ModuleScope } from "@pontix/core";

/**
 * `pontix tokens create | list | revoke`: API tokens without the panel.
 *
 * The secret goes to stdout and nothing else does, so `TOKEN=$(pontix tokens
 * create ...)` holds exactly the secret; everything a person should read goes to
 * stderr. It is shown once: only its hash is kept.
 */

export const TOKENS_USAGE = `Usage:
  pontix tokens create --name <text> [--module <id>]... [--tool <name>]...
                       [--account <name|@primary>]... [--write] [--expires <30d|12h|2w>]
                       [--tokens-file <path>]
  pontix tokens list [--tokens-file <path>]
  pontix tokens revoke <id> [--tokens-file <path>]`;

export interface TokensIo {
  readonly store: ApiTokenStore;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly now?: () => number;
}

/** What each action takes: flags with a value, and switches. Anything else is refused. */
const CREATE_FLAGS = { value: ["--name", "--module", "--tool", "--account", "--expires", "--tokens-file"], switches: ["--write"] };
const OTHER_FLAGS = { value: ["--tokens-file"], switches: [] as string[] };

export function runTokens(named: readonly string[], flags: readonly string[], io: TokensIo): void {
  const [action, id] = named;
  // Before anything is made: a flag that was not understood must not leave a
  // token with the scope or the expiry it was meant to change.
  checkFlags(flags, action === "create" ? CREATE_FLAGS : OTHER_FLAGS);
  if (action === "create" && named.length === 1) return create(flags, io);
  if (action === "list" && named.length === 1) return list(io);
  if (action === "revoke" && id !== undefined && named.length === 2) return revoke(id, io);
  throw new Error(TOKENS_USAGE);
}

function checkFlags(flags: readonly string[], allowed: { readonly value: readonly string[]; readonly switches: readonly string[] }): void {
  const seen = new Set<string>();
  for (let index = 0; index < flags.length; index += 1) {
    const flag = flags[index] as string;
    if (allowed.switches.includes(flag)) continue;
    if (!allowed.value.includes(flag)) {
      const bare = flag.split("=")[0] as string;
      const hint = flag.includes("=") && [...allowed.value, ...allowed.switches].includes(bare) ? ` Write the value as a separate word: ${bare} <value>.` : "";
      throw new Error(`Unknown option "${flag}".${hint}\n${TOKENS_USAGE}`);
    }
    index += 1; // its value
    if (flag === "--tokens-file") {
      if (seen.has(flag)) throw new Error("--tokens-file is given once.");
      seen.add(flag);
    }
  }
}

function create(flags: readonly string[], io: TokensIo): void {
  const name = values(flags, "--name");
  if (name.length !== 1) throw new Error("Name the token once: pontix tokens create --name <text>");
  const modules = values(flags, "--module");
  const tools = values(flags, "--tool");
  const accounts = values(flags, "--account");
  const scope = buildScope(modules, tools, accounts, flags.includes("--write"));

  const expires = values(flags, "--expires");
  if (expires.length > 1) throw new Error("--expires is given once.");
  const now = io.now?.() ?? Date.now();
  const expiresAt = expires[0] === undefined ? undefined : new Date(now + durationMs(expires[0]));

  const { secret, token } = io.store.create({ name: name[0] as string, scope, ...(expiresAt === undefined ? {} : { expiresAt }) });
  io.out(`${secret}\n`);
  io.err(
    `Created token ${token.id} (${token.name}). This secret is shown once and cannot be recovered; only its hash is kept.\n` +
      `  reaches   ${describeScope(scope)}\n` +
      `  expires   ${token.expiresAt ?? "never"}\n` +
      `Send it as "Authorization: Bearer <secret>" to /api/v1.\n`,
  );
}

function list(io: TokensIo): void {
  const problem = io.store.problem();
  if (problem !== undefined) throw new Error(`${io.store.path} cannot be read (${problem}), so no token is valid. Fix or remove the file.`);
  // Entries that were not understood are not valid tokens; say so, or a token
  // that "is not there" looks like one that was never made.
  for (const problem of io.store.problems()) io.err(`Warning: ${problem.path} ${problem.reason}.\n`);
  const now = io.now?.() ?? Date.now();
  const tokens = io.store.list().map((token) => ({
    ...token,
    ...(token.expiresAt !== undefined && Date.parse(token.expiresAt) <= now ? { expired: true } : {}),
  }));
  io.out(`${JSON.stringify({ tokens }, null, 2)}\n`);
}

function revoke(id: string, io: TokensIo): void {
  if (!io.store.revoke(id)) throw new Error(`There is no token with id "${id}". pontix tokens list shows them.`);
  io.out(`Revoked token ${id}. It stops working on the next request.\n`);
}

/**
 * The scope the flags describe. Tools and accounts belong to a module, so with
 * several modules (or none) there is nothing to say which one they narrow:
 * that is refused instead of guessed.
 */
function buildScope(modules: readonly string[], tools: readonly string[], accounts: readonly string[], writes: boolean): ApiTokenScope {
  if (modules.length === 0) {
    if (tools.length > 0 || accounts.length > 0) throw new Error("--tool and --account narrow one module: add --module <id>.");
    return { modules: "*", writes };
  }
  if (new Set(modules).size !== modules.length) throw new Error("--module is repeated with the same id.");
  if ((tools.length > 0 || accounts.length > 0) && modules.length !== 1) {
    throw new Error("--tool and --account narrow one module, so they need exactly one --module. Make one token per module instead.");
  }
  const only = modules[0] as string;
  const narrowed: ModuleScope = {
    ...(tools.length === 0 ? {} : { tools }),
    ...(accounts.length === 0 ? {} : { accounts }),
  };
  return {
    modules: Object.fromEntries(modules.map((id) => [id, id === only ? narrowed : {}])),
    writes,
  };
}

function describeScope(scope: ApiTokenScope): string {
  const reach =
    scope.modules === "*"
      ? "every module"
      : Object.entries(scope.modules)
          .map(([id, entry]) => {
            const parts = [
              entry.tools === undefined ? undefined : `tools ${entry.tools.join(", ")}`,
              entry.accounts === undefined ? undefined : `accounts ${entry.accounts.join(", ")}`,
            ].filter((part) => part !== undefined);
            return parts.length === 0 ? id : `${id} (${parts.join("; ")})`;
          })
          .join(", ");
  return `${reach}; ${scope.writes ? "may write" : "read only"}`;
}

const UNITS: Readonly<Record<string, number>> = { h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** `12h`, `30d` or `2w`. Anything else is an error: a typo must not mean "never". */
function durationMs(text: string): number {
  const match = /^([1-9][0-9]{0,3})([hdw])$/.exec(text);
  if (match === null) throw new Error(`--expires "${text}" is not a duration. Use hours, days or weeks: 12h, 30d, 2w.`);
  return Number(match[1]) * (UNITS[match[2] as string] as number);
}

/** Every value given for a flag that may repeat. The caller's parser has already checked each has one. */
function values(flags: readonly string[], flag: string): string[] {
  const found: string[] = [];
  for (let index = 0; index < flags.length; index += 1) {
    if (flags[index] === flag) found.push(flags[index + 1] as string);
  }
  return found;
}
