import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import {
  ApiTokenStore,
  ApiTokensUnreadableError,
  FileLockTimeoutError,
  PRIMARY_RULE_ACCOUNT,
  parseApiTokenScope,
  type ApiTokenInfo,
  type ApiTokenScope,
  type ModuleScope,
} from "@pontix/core";
import { bareToolName, type PanelConfig } from "./config.js";
import type { PanelModule } from "./modules.js";

/**
 * The panel's side of the REST API's tokens: list them, make one, revoke one.
 *
 * The tokens are the file `pontix serve` and `pontix tokens` use, through the
 * same store, so a token made here works on the next request and one revoked
 * here stops. Two rules run through it. The secret is in the response that
 * creates the token and nowhere else (not in a list, not in a log: this file
 * writes none). And a scope is only ever taken from what is installed and
 * switched on now, so a typo cannot make a token that quietly reaches nothing.
 */

export type ApiTokensRoute =
  | { readonly action: "list" }
  | { readonly action: "create" }
  | { readonly action: "revoke"; readonly id: string };

const COLLECTION = "/api/tokens";
const MEMBER = /^\/api\/tokens\/([A-Za-z0-9_-]{1,64})$/;

export function parseApiTokensRoute(method: string | undefined, pathname: string): ApiTokensRoute | undefined {
  if (pathname === COLLECTION) {
    if (method === "GET") return { action: "list" };
    return method === "POST" ? { action: "create" } : undefined;
  }
  const match = MEMBER.exec(pathname);
  return match !== null && method === "DELETE" ? { action: "revoke", id: match[1] as string } : undefined;
}

/** More than a token ever needs, but a scope can name every tool of several connectors. */
export const API_TOKEN_BODY_BYTES = 64 * 1024;
/**
 * How long the panel waits for the lock another process holds. The wait is
 * synchronous (it stops the whole panel), so it is short: a busy lock is an
 * answer the owner can retry, not a frozen page.
 */
export const PANEL_LOCK_WAIT_MS = 400;
const MAX_EXPIRY_DAYS = 3650;
const DAY_MS = 86_400_000;

/** What the create form can choose from: one entry per connector or external MCP server that is on. */
export interface TokenFormModule {
  readonly id: string;
  readonly name: string;
  readonly kind: "connector" | "mcp-server";
  /** The module's own tool names, as a scope stores them. `write` is absent when it is not known. */
  readonly tools: readonly { readonly name: string; readonly write?: boolean }[];
  /** An external server has none. */
  readonly accounts: readonly { readonly name: string; readonly primary: boolean }[];
}

export interface ApiTokensApiOptions {
  readonly store: ApiTokenStore;
  /** What is installed and switched on now. */
  readonly modules: () => Promise<readonly TokenFormModule[]>;
  /** The API's base address as a client reaches it, and whether that is only the default. */
  readonly baseUrl: string;
  readonly baseUrlIsDefault: boolean;
  /** For a test. */
  readonly now?: () => number;
}

export interface ApiTokensContext {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly csrfPassed: boolean;
  readonly readBody: (limit: number) => Promise<Record<string, unknown> | undefined>;
}

export class ApiTokensApi {
  readonly #options: ApiTokensApiOptions;

  constructor(options: ApiTokensApiOptions) {
    this.#options = options;
  }

  async handle(route: ApiTokensRoute, context: ApiTokensContext): Promise<void> {
    const { response } = context;
    if (route.action === "list") return this.#list(response);
    if (!context.csrfPassed) return send(response, 403, { error: "csrf_check_failed" });
    try {
      if (route.action === "create") return await this.#create(context);
      return this.#revoke(response, route.id);
    } catch (error) {
      if (error instanceof ApiTokensUnreadableError) {
        // The file's name and the bare cause; the full path is the operator's business.
        const file = basename(this.#options.store.path);
        return send(response, 409, {
          error: "tokens_unreadable",
          file,
          message: `${file} cannot be read (${error.reason}), so nothing was changed. Fix or remove the file and try again.`,
        });
      }
      if (error instanceof FileLockTimeoutError) {
        return send(response, 503, {
          error: "tokens_busy",
          message: "Another Pontix process is changing the tokens right now, so nothing was changed. Try again in a moment.",
        });
      }
      throw error;
    }
  }

  /** The names of the tokens that still exist, by id. An unreadable file names none. */
  namesOf(ids: readonly string[]): [string, string][] {
    const wanted = new Set(ids);
    return this.#options.store.list().flatMap((token): [string, string][] => (wanted.has(token.id) ? [[token.id, token.name]] : []));
  }

  async #list(response: ServerResponse): Promise<void> {
    const { store } = this.#options;
    const file = store.read();
    const now = (this.#options.now ?? Date.now)();
    const form = await this.#form();
    // The tokens are listed whatever happens to the connector listing: a token
    // that leaked must always be visible and revocable. Only the form needs it.
    const common = {
      baseUrl: this.#options.baseUrl,
      baseUrlIsDefault: this.#options.baseUrlIsDefault,
      modules: form ?? [],
      ...(form === undefined ? { modulesUnavailable: true } : {}),
    };
    if (file.state === "unreadable") {
      return send(response, 200, { ...common, state: "unreadable", file: basename(store.path), reason: file.reason, tokens: [], problems: [] });
    }
    send(response, 200, {
      ...common,
      state: "ok",
      tokens: store.list().map((token) => describe(token, now)),
      problems: file.problems,
    });
  }

  async #create(context: ApiTokensContext): Promise<void> {
    const { response } = context;
    const asked = readCreateRequest(await context.readBody(API_TOKEN_BODY_BYTES));
    if (typeof asked === "string") return send(response, 400, { error: asked });
    const form = await this.#form();
    if (form === undefined) return send(response, 503, { error: "modules_unavailable" });
    const scope = checkedScope(asked.scope, form);
    if (typeof scope === "string") return send(response, scope === "bad_scope" ? 400 : 404, { error: scope });

    const now = (this.#options.now ?? Date.now)();
    const { secret, token } = this.#options.store.create({
      name: asked.name,
      scope,
      ...(asked.expiresInDays === null ? {} : { expiresAt: new Date(now + asked.expiresInDays * DAY_MS) }),
    });
    // The one place the secret is ever written out. (`cache-control: no-store`
    // is already on every response from this panel.)
    send(response, 201, { secret, token: describe(token, now) });
  }

  #revoke(response: ServerResponse, id: string): void {
    if (!this.#options.store.revoke(id)) return send(response, 404, { error: "no_such_token" });
    send(response, 200, { revoked: id });
  }

  /** The form's modules, or undefined when what is installed cannot be listed right now. */
  async #form(): Promise<readonly TokenFormModule[] | undefined> {
    try {
      return await this.#options.modules();
    } catch {
      return undefined;
    }
  }
}

function describe(token: ApiTokenInfo, now: number): ApiTokenInfo & { readonly expired: boolean } {
  return { ...token, expired: token.expiresAt !== undefined && Date.parse(token.expiresAt) <= now };
}

function send(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) return;
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

interface CreateRequest {
  readonly name: string;
  readonly scope: unknown;
  /** `null` is "never", said on purpose: leaving it out is a mistake, not a choice. */
  readonly expiresInDays: number | null;
}

/** The request, or the error code it earns. An unknown key is refused, not skipped. */
function readCreateRequest(body: Record<string, unknown> | undefined): CreateRequest | string {
  if (body === undefined) return "bad_request";
  const allowed = new Set(["name", "scope", "expiresInDays"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) return "bad_request";
  const { name, scope, expiresInDays } = body;
  if (typeof name !== "string" || name.trim() === "" || name.trim().length > 80) return "bad_name";
  if (scope === undefined) return "bad_scope";
  if (expiresInDays !== null && !(typeof expiresInDays === "number" && Number.isInteger(expiresInDays) && expiresInDays >= 1 && expiresInDays <= MAX_EXPIRY_DAYS)) {
    return "bad_expiry";
  }
  return { name: name.trim(), scope, expiresInDays: expiresInDays as number | null };
}

/**
 * The scope the form may make, or the error code: the shape from core's parser,
 * then every module, tool and account against what is on now. A primary account
 * asked for by its name is stored as `@primary`, so a rename keeps the scope.
 */
function checkedScope(asked: unknown, form: readonly TokenFormModule[]): ApiTokenScope | string {
  const parsed = parseApiTokenScope(asked);
  if (typeof parsed === "string") return "bad_scope";
  if (parsed.modules === "*") return parsed;
  const entries = Object.entries(parsed.modules);
  if (entries.length === 0) return "bad_scope";

  const modules: Record<string, ModuleScope> = {};
  for (const [id, entry] of entries) {
    const known = form.find((candidate) => candidate.id === id);
    if (known === undefined) return "unknown_module";
    // An empty list would mean "nothing", which no one asks for by choosing nothing: leave the limit out instead.
    if (entry.tools?.length === 0 || entry.accounts?.length === 0) return "bad_scope";
    const tools = entry.tools === undefined ? undefined : [...new Set(entry.tools)];
    if (tools?.some((tool) => !known.tools.some((candidate) => candidate.name === tool)) === true) return "unknown_tool";
    const accounts = entry.accounts === undefined ? undefined : [...new Set(entry.accounts.map((account) => storedAccount(known, account)))];
    if (accounts?.some((account) => account === undefined) === true) return "unknown_account";
    modules[id] = {
      ...(tools === undefined ? {} : { tools }),
      ...(accounts === undefined ? {} : { accounts: accounts as string[] }),
    };
  }
  return { modules, writes: parsed.writes };
}

function storedAccount(module: TokenFormModule, asked: string): string | undefined {
  const found = module.accounts.find((account) => account.name === asked || (account.primary && asked === PRIMARY_RULE_ACCOUNT));
  if (found === undefined) return undefined;
  return found.primary ? PRIMARY_RULE_ACCOUNT : found.name;
}

/**
 * Where the API answers, as a client reaches it: the MCP address's origin (the
 * same place, in the same container) and `/api/v1`. Without an MCP address the
 * panel runs alone, and `pontix serve --http` listens on 7800 unless told otherwise.
 */
export function apiBaseUrl(mcpUrl: string | undefined): { readonly url: string; readonly isDefault: boolean } {
  if (mcpUrl !== undefined) {
    try {
      return { url: `${new URL(mcpUrl).origin}/api/v1`, isDefault: false };
    } catch {
      // Not an address after all: say the default rather than make one up.
    }
  }
  return { url: "http://127.0.0.1:7800/api/v1", isDefault: true };
}

/** The store the panel uses: the same file as everyone else, but with a short wait for the lock. */
export function panelTokenStore(path: string, now?: () => number): ApiTokenStore {
  return new ApiTokenStore(path, { lock: { waitMs: PANEL_LOCK_WAIT_MS }, ...(now === undefined ? {} : { now }) });
}

/**
 * What a token can be made for: the connectors and external MCP servers that
 * are switched on. A switched-off one reaches nothing, so offering it would
 * make a token that looks wider than it is.
 */
export function tokenFormModules(modules: readonly PanelModule[], config: PanelConfig): readonly TokenFormModule[] {
  const connectors = modules
    .filter((module) => module.enabled)
    .map((module): TokenFormModule => ({
      id: module.id,
      name: module.displayName,
      kind: "connector",
      tools: module.tools.map((tool) => ({ name: bareToolName(module.id, tool.name), write: !tool.readOnly })),
      accounts: module.accounts.map((account) => ({ name: account.name, primary: account.primary })),
    }));
  const servers = Object.entries(config.mcpServers ?? {})
    .filter(([, server]) => server.enabled)
    .map(([id, server]): TokenFormModule => ({
      id,
      name: id,
      kind: "mcp-server",
      // The upstream names the owner switched on; whether each may write is only known after a test.
      tools: Object.entries(server.tools).filter(([, on]) => on).map(([name]) => ({ name })),
      accounts: [],
    }));
  return [...connectors, ...servers];
}
