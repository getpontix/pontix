import {
  PontixError,
  type Adapter,
  type AdapterContext,
  type AdapterSession,
  type PontixErrorCode,
  type ToolDefinition,
} from "@pontix/core";
import type { z } from "zod";
import { withAccount } from "./account-argument.js";
import { recordedCaller, type Caller, type FailureReason, type RecordedCaller } from "./caller.js";
import { describeError } from "./describe-error.js";
import { collectSavedFiles, type SavedFile } from "./saved-files.js";
import { qualifiedToolName } from "./names.js";
import { accountRefusal, slotAsked, toolRefusal } from "./restriction.js";
import { refusal, type PermissionOptions, type Refusal, type ToolOrigin } from "./permissions.js";

/**
 * Running a connector's tools, whatever asked for them.
 *
 * Permissions, which account answers, the cache, the session lease, timing and
 * the record of what happened live here and nowhere else. An access path (MCP
 * today) lists what `buildTools` gives it, shows that to its client in its own
 * way, and turns each `ToolResult` back into its own kind of answer. It owns
 * how a request arrives and how an answer is shaped, and nothing about whether
 * a call may run.
 *
 * This file imports no protocol. A test walks everything reachable from the
 * engine's index and fails on a protocol package, so that stays true.
 */

/** The accounts of one module, as the engine needs them. `ModuleAccounts` satisfies it as it is. */
export interface AccountsPort {
  names(): readonly string[];
  primary(): string;
  /** Throws a `PontixError` for an account that is unknown or not serving. */
  resolve(account: string | undefined): { runtime: AccountRuntime; name: string; primary: boolean };
  /** What the primary was called when the server started, which is what a write grant's name meant. */
  boundPrimary(): string;
  boundLegacyPrimary(): boolean;
}

/** One account's live connection. Asked per call, never kept, so a credential reload is picked up. */
export interface AccountRuntime {
  borrow(): AccountLease;
  cacheFor(tool: string, ttlMs: number): ToolCache;
}

export interface AccountLease {
  readonly session: AdapterSession;
  readonly context: AdapterContext;
  /** Gives the session back. A session swapped out meanwhile is closed only when the last lease is. */
  done(): void;
}

export interface ToolCache {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  wrap(key: string, produce: () => Promise<unknown>): Promise<unknown>;
}

/** What one call did, for whoever keeps the activity record. */
export interface CallRecord extends RecordedCaller {
  readonly at: number;
  readonly module: string;
  readonly tool: string;
  /** Absent means the primary account, so a single-account setup records what it always did. */
  readonly account?: string;
  readonly outcome: "ok" | "error" | "cached";
  readonly durationMs: number;
  readonly code?: string;
  readonly detail?: string;
}

export interface CallRecorder {
  record(event: CallRecord): void;
}

export interface ToolFailure {
  readonly ok: false;
  readonly error: {
    /** `internal_error` for anything that was not a `PontixError`: its own message is never exposed. */
    readonly code: PontixErrorCode | "internal_error";
    readonly retryAfterMs?: number;
  };
  /** Safe to show a person or a model: the mapped text, never a raw upstream payload or credential. */
  readonly message: string;
  /** Set for a refusal by the operator's rules and for a wrong account or tool, which share a code with the tool's own failures. */
  readonly reason?: FailureReason;
}

export interface ToolSuccess {
  readonly ok: true;
  readonly data: unknown;
  /**
   * `data` as indented JSON, for a path that shows text.
   *
   * Encoded here so a result JSON cannot carry (a BigInt, a cycle) is a failed
   * and recorded call rather than something every access path has to catch.
   * `undefined` when `data` is, as `JSON.stringify` gives.
   */
  readonly json: string | undefined;
  /** Answered from the cache, so nothing went upstream. */
  readonly cached: boolean;
  /**
   * The account that answered, the primary one included. Absent for an external
   * MCP server's tool, which has no accounts.
   */
  readonly account?: string;
  /**
   * Files this call stored, for a caller that has to fetch them itself. Beside
   * `data`, never in it: what a connector returns is not changed to say so.
   * Absent when it stored none.
   */
  readonly files?: readonly SavedFile[];
}

export type ToolResult = ToolSuccess | ToolFailure;

/** One tool the engine serves under the current permissions. */
export interface EngineTool {
  /** What a client sees: `<moduleId>_<tool>`. */
  readonly name: string;
  readonly moduleId: string;
  /** The adapter's own name for it, which consent is stored under. */
  readonly toolName: string;
  readonly description: string;
  /** The input as a client has to send it, with the optional `account` argument when the tool can carry one. */
  readonly inputSchema: z.ZodTypeAny;
  /** False when the tool cannot take an `account` argument and so always runs on the primary account. */
  readonly routesAccounts: boolean;
  readonly readOnly: boolean;
  readonly thirdPartyData?: readonly string[];
  /**
   * Validates `raw` against `inputSchema` and runs the tool.
   *
   * Input that does not validate is an `invalid_input` failure naming the paths;
   * the tool does not run and nothing is recorded. The engine never adds a value
   * that was sent, but the wording is the schema's: an unknown key of a strict
   * object or a record is named, and a refinement says what its author wrote.
   */
  invoke(raw: unknown, caller?: Caller): Promise<ToolResult>;
  /**
   * Runs the tool on input that was already parsed with this tool's own
   * `inputSchema`.
   *
   * For a host that has to parse before it can call anything, as the MCP SDK
   * does. Parsing again here would apply a schema's transforms and defaults a
   * second time, so this path does not parse. No host may call it with input it
   * has not parsed with exactly this schema: it is the one door that skips
   * validation.
   */
  invokeParsed(input: unknown, caller?: Caller): Promise<ToolResult>;
}

/** The tools of a module, in the adapter's order, each served or left out and why. */
export type CatalogueEntry =
  | { readonly kind: "served"; readonly tool: EngineTool }
  | { readonly kind: "skipped"; readonly name: string; readonly refusal: Refusal };

/**
 * What a module offers under these permissions.
 *
 * `options` is kept and read on every call as well as now: a consent withdrawn
 * after this was built has to refuse the call even to a host that still holds
 * the tool, and the object may expose the consent through a getter. Never
 * copy it.
 */
export function buildTools(
  adapter: Adapter<AdapterSession>,
  accounts: AccountsPort,
  options: PermissionOptions,
  recorder?: CallRecorder,
): CatalogueEntry[] {
  return adapter.tools.map((tool): CatalogueEntry => {
    const name = qualifiedToolName(adapter.id, tool.name);
    const origin: ToolOrigin = { moduleId: adapter.id, qualifiedName: name, toolName: tool.name };

    const refused = refusal(tool, origin, options);
    if (refused !== undefined) return { kind: "skipped", name, refusal: refused };

    const known = accounts.names();
    const routed = withAccount(tool.input, known, accounts.primary());
    const inputSchema = routed ?? tool.input;
    const invokeParsed = (input: unknown, caller?: Caller): Promise<ToolResult> =>
      run(adapter, accounts, options, recorder, tool, origin, routed !== undefined, input, caller);

    return {
      kind: "served",
      tool: {
        name,
        moduleId: adapter.id,
        toolName: tool.name,
        description:
          routed === undefined && known.length > 1
            ? `${tool.description} Always runs against the primary account.`
            : tool.description,
        inputSchema,
        routesAccounts: routed !== undefined,
        readOnly: tool.readOnly,
        ...(tool.thirdPartyData === undefined ? {} : { thirdPartyData: tool.thirdPartyData }),
        invokeParsed,
        async invoke(raw, caller) {
          let parsed: Awaited<ReturnType<typeof inputSchema.safeParseAsync>>;
          try {
            parsed = await inputSchema.safeParseAsync(raw);
          } catch (error) {
            // Not a validation issue: a transform or refinement of the adapter's
            // threw. Its message is the adapter's own and is not shown.
            return failure(error);
          }
          if (!parsed.success) {
            // Paths and the schema's own wording. The engine adds no value that
            // was sent: a rejected argument may be a secret in the wrong place.
            const problems = parsed.error.issues
              .map((issue) => `${issue.path.length === 0 ? "input" : issue.path.join(".")}: ${issue.message}`)
              .join("; ");
            return failure(new PontixError("invalid_input", `Invalid arguments for ${name}: ${problems}`));
          }
          return invokeParsed(parsed.data, caller);
        },
      },
    };
  });
}

async function run(
  adapter: Adapter<AdapterSession>,
  accounts: AccountsPort,
  options: PermissionOptions,
  recorder: CallRecorder | undefined,
  tool: ToolDefinition<AdapterSession, z.ZodTypeAny>,
  origin: ToolOrigin,
  routesAccounts: boolean,
  raw: unknown,
  caller: Caller | undefined,
): Promise<ToolResult> {
  // The adapter never sees `account`: it is routing, not input.
  let input = raw;
  let asked: string | undefined;
  if (routesAccounts && typeof raw === "object" && raw !== null) {
    const { account: requested, ...rest } = raw as Record<string, unknown>;
    input = rest;
    asked = typeof requested === "string" ? requested : undefined;
  }

  const startedAt = Date.now();
  let account: string | undefined;
  const record = (outcome: "ok" | "error" | "cached", error?: unknown): void => {
    const described = error === undefined ? undefined : describeError(error);
    recorder?.record({
      at: startedAt,
      module: adapter.id,
      tool: origin.qualifiedName,
      // Absent means the primary account, so a single-account setup
      // writes exactly what it always did.
      ...(account === undefined ? {} : { account }),
      ...recordedCaller(caller),
      outcome,
      durationMs: Date.now() - startedAt,
      ...(error instanceof PontixError ? { code: error.code } : {}),
      // The mapped message, which for a drifted upstream names the keys
      // the service actually sent. That is the whole point of recording it.
      ...(described === undefined ? {} : { detail: described }),
    });
  };
  const fail = (error: unknown, reason?: FailureReason): ToolFailure => {
    record("error", error);
    return failure(error, reason);
  };

  // The caller's own limits, before anything about the account is revealed or a
  // session is taken. They only narrow: the operator's rules are asked below
  // exactly as for a caller with none.
  const restriction = caller?.restriction;
  if (restriction !== undefined) {
    const out = toolRefusal(restriction, { moduleId: adapter.id, toolName: tool.name, name: origin.qualifiedName, readOnly: tool.readOnly });
    if (out !== undefined) return fail(out, "token_scope");
    const filter = restriction.accountFilter(adapter.id);
    if (filter !== undefined) {
      // Decided from the name alone, so an account that does not exist and one
      // that is out of scope are the same answer. A tool that takes no account
      // runs on the primary, which is the slot checked then.
      const slot = slotAsked(accounts, asked);
      if (slot === undefined || !filter(slot)) return fail(accountRefusal(), "token_scope");
    }
  }

  let target: ReturnType<AccountsPort["resolve"]>;
  try {
    target = accounts.resolve(asked);
  } catch (error) {
    // The only thing `resolve` refuses as bad input is a name the module does not have.
    return fail(error, error instanceof PontixError && error.code === "invalid_input" ? "unknown_account" : undefined);
  }
  if (!target.primary) account = target.name;

  // Asked again here, not only when the tool was listed, and with the account
  // the call is for: a consent or a permission changed since then must refuse a
  // host that still holds the tool, and a write grant or a deny may be about
  // this account only. The same function that decided the listing decides this.
  const refused = refusal(tool, origin, options, {
    slot: target.primary ? "" : target.name,
    primaryName: accounts.primary(),
    boundPrimary: accounts.boundPrimary(),
    legacyPrimary: accounts.boundLegacyPrimary(),
  });
  if (refused !== undefined) return fail(refusalError(refused, adapter.id, origin, target.name), refusalReason(refused));

  const { runtime } = target;
  let lease: AccountLease;
  try {
    lease = runtime.borrow();
  } catch (error) {
    return fail(error);
  }
  const saved: SavedFile[] = [];
  const execute = async (): Promise<unknown> =>
    collectSavedFiles(tool.name, saved, () => tool.execute(lease.session, input, lease.context));

  // Everything from here on is inside the boundary that returns the lease: an
  // input no cache key can be made from must not keep a session borrowed.
  try {
    // Per account: an answer fetched as one account is never served to another.
    const cache = tool.cacheTtlMs === undefined ? undefined : runtime.cacheFor(tool.name, tool.cacheTtlMs);
    let data: unknown;
    let wasCached = false;
    if (cache === undefined) {
      data = await execute();
    } else {
      const key = JSON.stringify(input);
      // Asked before the call so a served-from-cache answer is reported as
      // such: a panel showing "12 calls" is misleading if 11 never left.
      const hit = cache.get(key);
      wasCached = hit !== undefined;
      if (hit !== undefined) {
        data = hit;
      } else {
        data = await execute();
        // An answer that stored a file is not kept: a second call would get the
        // data without the references to the file, and a REST caller would have
        // no way to reach it. Storing again is what it did before caching.
        if (saved.length === 0) cache.set(key, data);
      }
    }
    record(wasCached ? "cached" : "ok");
    // After the record: the call did succeed. A result that cannot be encoded
    // then becomes a second, failed event, as it always has.
    const json = JSON.stringify(data, null, 2) as string | undefined;
    return { ok: true, data, json, cached: wasCached, account: target.name, ...(saved.length === 0 ? {} : { files: saved }) };
  } catch (error) {
    return fail(error);
  } finally {
    // Given back whatever happened: a session swapped out while this call
    // was running is closed only once the last call using it returns.
    lease.done();
  }
}

/** Says what to do about a refusal, never what was sent: no input value reaches this text. */
function refusalError(refused: Refusal, moduleId: string, origin: ToolOrigin, accountName: string): PontixError {
  switch (refused.gate) {
    case "denied":
      return new PontixError(
        "not_supported",
        refused.reason === "rule"
          ? `The operator blocked ${origin.qualifiedName} for account "${accountName}" in the control panel.`
          : `${origin.qualifiedName} is blocked because the permission rules for ${moduleId} could not be read. Fix panel.json.`,
      );
    case "third_party_data":
      return new PontixError(
        "not_supported",
        `${origin.qualifiedName} returns other people's data (${refused.returns.join(", ")}) and the operator has not allowed it. ` +
          "Allow it in the control panel, or start the server with allowThirdPartyData.",
      );
    case "writes":
      return new PontixError(
        "not_supported",
        `Writes are not enabled for account "${accountName}" of ${moduleId}. ` +
          `Grant it with --allow-writes=${moduleId}:${accountName}, or ${moduleId} for every account.`,
      );
  }
}

function refusalReason(refused: Refusal): FailureReason {
  switch (refused.gate) {
    case "denied":
      return "blocked";
    case "writes":
      return "writes";
    case "third_party_data":
      return "third_party_data";
  }
}

export function failure(error: unknown, reason?: FailureReason): ToolFailure {
  const known = error instanceof PontixError;
  return {
    ok: false,
    error: {
      code: known ? error.code : "internal_error",
      ...(known && error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
    },
    message: describeError(error),
    ...(reason === undefined ? {} : { reason }),
  };
}
