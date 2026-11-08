import type { z } from "zod";
import type { CredentialSpec, ResolvedCredentials } from "./credentials.js";
import type { Logger } from "./logger.js";
import type { RateLimiter } from "./rate-limit.js";

/**
 * The contract every connector implements.
 *
 * An adapter describes *what* it can do; it never imports the MCP SDK and
 * never speaks the protocol. `@conduit/mcp-runtime` turns this declaration
 * into a server. That separation is the whole point of the project: upstream
 * services break often, and when one does, only its adapter changes.
 */
export interface Adapter<TSession extends AdapterSession = AdapterSession> {
  /** Stable identifier, lowercase. Becomes the MCP tool prefix: `wallapop_search_listings`. */
  readonly id: string;
  readonly displayName: string;
  /** Link to the service, so users can check its terms before enabling the adapter. */
  readonly homepage: string;
  /** Where the data comes from. Declared, not hidden — it sets the maintenance expectation. */
  readonly sourceKind: AdapterSourceKind;
  /**
   * What kind of service this is, for anything that groups connectors.
   *
   * Declared by the adapter rather than inferred from its id, because the thing
   * that knows a supermarket from a padel court is the module, and a catalogue
   * that has to keep its own table of ids stops being a catalogue.
   */
  readonly category: AdapterCategory;
  /**
   * Where the service is, when it is anywhere in particular.
   *
   * Optional, and absent is a real answer rather than a gap to fill: a
   * connector can serve half of Europe or no country at all, and a catalogue
   * that grouped it under one would hide it from most of the people it works
   * for. Declare it only when the service itself is national.
   */
  readonly country?: CountryCode;
  readonly credentials: CredentialSpec;
  /**
   * When a live account last confirmed this connector's field names.
   *
   * `YYYY-MM-DD`, or absent. Absent is the honest default and it means
   * something specific: the endpoints may be right and the **field names are
   * still guesses**, because these APIs publish no schema and a captured
   * request says nothing about the response. A connector in that state answers
   * a first call with `upstream_changed` about as often as not, and the person
   * deciding whether to enable it deserves to know before they try.
   *
   * Set it from a `conduit capture <module>` run against a real account, and
   * only then. It is a claim about evidence, so a date nobody can point at is
   * worse than none.
   */
  readonly verifiedAt?: string;
  readonly tools: readonly ToolDefinition<TSession, z.ZodTypeAny>[];

  /** Builds an authenticated session. Called once per server start. */
  createSession(context: AdapterContext): Promise<TSession>;
}

/**
 * How an adapter obtains data, from most to least stable. Anything below
 * `official_api` can break without warning and must be labelled as such.
 */
export type AdapterSourceKind = "official_api" | "authorized_export" | "private_api" | "browser_automation";

/**
 * A closed set, so every consumer can label all of them and none has to guess.
 * Add a member here before adding a connector that needs it.
 */
export type AdapterCategory =
  | "supermarket"
  | "marketplace"
  | "sport"
  | "telco"
  | "delivery"
  | "utility"
  | "transport"
  | "calendar"
  | "other";

/**
 * ISO 3166-1 alpha-2, uppercase. A closed set, like `AdapterCategory` and for
 * the same reason: the field exists so a catalogue can group by it, and a
 * grouping is worth exactly as much as the guarantee that `ES`, `es` and `ESP`
 * cannot all arrive to mean Spain. A branded string would move that check to a
 * cast at the point of declaration, which is the one place nobody re-reads.
 *
 * Add a member here before adding a connector that needs it.
 */
export type CountryCode = "ES";

export interface AdapterContext {
  readonly credentials: ResolvedCredentials;
  readonly logger: Logger;
  readonly limiter: RateLimiter;
}

export interface AdapterSession {
  /** Cheap call that proves the credentials still work. */
  healthcheck(): Promise<void>;
  close(): Promise<void>;
}

/**
 * A single capability exposed to the model.
 *
 * `readOnly` is not documentation — the runtime refuses to register a
 * write-capable tool unless the operator explicitly opted in.
 */
export interface ToolDefinition<TSession extends AdapterSession, TInput extends z.ZodTypeAny> {
  /** Unqualified name, e.g. `search_listings`. The adapter id is prefixed by the runtime. */
  readonly name: string;
  /**
   * What this tool does, written for a model. **This is the contract**: it is
   * what a model reads to decide whether to call the tool, and it stays in
   * English so every model and every contributor reads the same words.
   */
  readonly description: string;
  /**
   * The same thing said for a person, by locale — `{ es: "…" }`.
   *
   * For interfaces a human reads, where a table with translated headings and
   * untranslated values reads broken. Optional, and a locale that is missing
   * falls back to `description` rather than showing nothing.
   *
   * A model never reads these. That is the point of keeping them separate: a
   * translation cannot change what a tool promises, only how it is explained,
   * so a wrong one is a bad label rather than a bad contract.
   */
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly input: TInput;
  readonly readOnly: boolean;
  /**
   * What this tool can return about people other than the operator.
   *
   * Declared, not discovered. A padel match carries the names, emails, phone
   * numbers and levels of the three other players; a marketplace listing
   * carries a seller's name, photos and location. That data is not the
   * operator's to hand anywhere, and what an MCP tool returns goes straight to
   * a model provider — often outside the EU.
   *
   * Absent means **only the operator's own data**, which is the case the
   * household exemption in Article 2(2)(c) covers and what this project is
   * built for. Present names the kinds, in words a person can weigh:
   * `["names", "levels"]`. The runtime leaves such a tool unregistered unless
   * the operator opts in, the same way a write-capable one is left out.
   *
   * Declaring it honestly is the contributor's job, exactly like `sourceKind`.
   * Nothing can detect a missing declaration, which is why it is a rule and
   * not a feature.
   */
  readonly thirdPartyData?: readonly string[];
  /** Optional response cache lifetime. Omit for data that must always be fresh. */
  readonly cacheTtlMs?: number;
  execute(session: TSession, input: z.infer<TInput>, context: AdapterContext): Promise<unknown>;
}

/** Identity helper that keeps `TInput` inferred at the call site. */
export function defineTool<TSession extends AdapterSession, TInput extends z.ZodTypeAny>(
  definition: ToolDefinition<TSession, TInput>,
): ToolDefinition<TSession, TInput> {
  return definition;
}

export function defineAdapter<TSession extends AdapterSession>(adapter: Adapter<TSession>): Adapter<TSession> {
  return adapter;
}
