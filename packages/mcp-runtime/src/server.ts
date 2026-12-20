import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { PontixError, RateLimiter, createLogger, type Adapter, type AdapterSession, type McpServerConfig, type PermissionPolicy } from "@pontix/core";
import { dirname, join } from "node:path";
import { AuditLog } from "./audit.js";
import { BrowserPool } from "./browser.js";
import { openStore, resolve, scrubDeclaredCredentials, reportStoreProblem, type Resolved } from "./credentials.js";
import type { ModuleAccounts } from "./module-accounts.js";
import { readRequestsPerMinute, type ModuleStatus, type ServeOptions, type ThirdPartyConsent } from "./options.js";
import { describeError } from "./describe-error.js";
import { mcpServersDir } from "./external/install.js";
import { ExternalHub, mcpOAuthStore, mcpSecretResolver, externalSupervisors, type ExternalServerStatus } from "./external/hub.js";
import { fileReadOnlyMemory } from "./external/state.js";
import { installProxyHandlers } from "./external/proxy-handlers.js";
import { MAX_RETRIES, MAX_RETRY_MS, POLL_MS, watchCredentials } from "./reload.js";
import { StatusReporter } from "./report.js";
import { servedToolNames, start, type StartedModule } from "./startup.js";
import { connectorCatalogue, failure, type Caller, type CatalogueTool } from "./engine/index.js";
import { qualifiedToolName, registerStatusTool, unmatchedRuleTools, unmatchedWriteGrants } from "./tools.js";

/** How long cleanup gets on a signal before the process exits regardless. */
const SHUTDOWN_GRACE_MS = 3_000;

/**
 * Serves any number of modules from one process over stdio.
 *
 * One MCP entry, every connector. Tools stay namespaced by module
 * (`mercadona_list_orders`), so adding a service is installing a module rather
 * than editing a client configuration.
 *
 * Startup is deliberately **tolerant**: each module resolves its own
 * credentials, opens its own session and runs its own healthcheck inside its
 * own failure boundary. A module with a missing password or a broken upstream
 * is reported as unavailable and its tools stay unregistered — the others
 * serve normally. That is what makes one process acceptable: without it, a
 * single misconfigured connector would take every other one down with it.
 */
export async function serveAdapters(
  adapters: readonly Adapter<AdapterSession>[],
  options: ServeOptions = {},
): Promise<Pick<StartedModules, "setEnabled" | "setThirdPartyConsent" | "setPermissions" | "replaceModule" | "addModule" | "removeModule" | "setMcpServers" | "catalogue">> {
  const { server, close, setEnabled, setThirdPartyConsent, setPermissions, replaceModule, addModule, removeModule, setMcpServers, catalogue } = await buildServer(adapters, options);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Exit is not gated on cleanup succeeding. A module that hangs or throws on
  // close must not leave the process ignoring SIGTERM with credentials resident
  // in memory, so cleanup gets a bounded grace period and then we go.
  const shutdown = async (): Promise<void> => {
    const grace = new Promise((done) => setTimeout(done, SHUTDOWN_GRACE_MS).unref());
    await Promise.race([close().catch(() => undefined), grace]);
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  // The client going away is how a stdio server normally ends. Closing here
  // gives an exclusive session's lock back at once, instead of leaving it for
  // the next process to find dead.
  process.stdin.once("end", () => void shutdown());
  process.stdin.once("close", () => void shutdown());
  return { setEnabled, setThirdPartyConsent, setPermissions, replaceModule, addModule, removeModule, setMcpServers, catalogue };
}

/**
 * Modules started once, ready to be served to one client or to many.
 *
 * `build` is what makes more than one client possible: an `McpServer` binds a
 * single transport, so every HTTP connection needs its own server — but they
 * all share these sessions, these limiters and these caches. Logging in once
 * per client would be both slow and rude to the upstream.
 */
export interface StartedModules {
  /** Status as it is now; read it again for every use, accounts and modules come and go. */
  readonly modules: () => readonly ModuleStatus[];
  readonly build: () => McpServer;
  /**
   * Makes exactly these modules the ones being served, by id.
   *
   * A module that is newly named is started and its tools appear on every
   * server that is connected; one that is no longer named has its tools taken
   * back and its sessions closed once the calls already running return. Ids
   * that match no loaded module are ignored. Resolves when the change has been
   * applied, and never rejects: a module that fails to start is reported as
   * unavailable and tried again later.
   */
  readonly setEnabled: (ids: readonly string[]) => Promise<void>;
  /**
   * Replaces what the operator consented to for tools that return other
   * people's data. For each started module whose served tools change, its tools
   * are removed from every connected server and registered again, so clients
   * get `tools/list_changed`; accounts and sessions are left alone. New
   * sessions use the new consent. Resolves once applied; never rejects.
   */
  readonly setThirdPartyConsent: (consent: ThirdPartyConsent) => Promise<void>;
  /**
   * Replaces the control panel's rules (`permissions`). Applied like the consent:
   * each started module whose served tools change is taken off every connected
   * server and registered again, accounts and sessions are left alone, and a
   * call is decided against the new rules at once, even through a tool handle
   * registered before. Resolves once applied; never rejects.
   */
  readonly setPermissions: (policy: PermissionPolicy | undefined) => Promise<void>;
  /**
   * Swaps the code behind a loaded module, for a newer version of the same
   * adapter. Runs in the same queue as `setEnabled`, so the two never overlap.
   *
   * A module that is being served is taken down (its tools leave every
   * connected server, its sessions close once running calls return) and brought
   * up again with the new adapter, on the same limiter; clients get
   * `tools/list_changed`. A module that is switched off is only swapped, so the
   * next switch-on uses the new code. Consent is applied afresh to the new
   * tools: one whose declared kinds changed is not served until the operator
   * allows the new kinds.
   *
   * Rejects, changing nothing, when `adapter.id` is not `id` or no module with
   * that id was loaded: this can replace a module's code, never add a module.
   */
  readonly replaceModule: (id: string, adapter: Adapter<AdapterSession>) => Promise<void>;
  /**
   * Adds a module that was not loaded when the server started: a connector
   * installed into the module layer while it runs. Runs in the same queue as
   * `setEnabled`. The module is loaded, not served: it starts switched off, and
   * the next `setEnabled` that names it brings it up, exactly as for a module
   * that was loaded at start. Its credentials come from the store, opened
   * afresh, and from whatever its own variables still hold in the environment.
   *
   * Does nothing for an id that is already loaded, so a repeat is harmless;
   * replacing the code of a loaded module is `replaceModule`.
   */
  readonly addModule: (adapter: Adapter<AdapterSession>) => Promise<void>;
  /**
   * Takes a module out for good: it is taken down as `setEnabled` would, its
   * tools leave every connected server, and it is forgotten. Does nothing for an
   * id that is not loaded. The code it imported stays in the process (Node
   * cannot unload a module), which is why the layer deletes its directory only
   * at the next start.
   */
  readonly removeModule: (id: string) => Promise<void>;
  /**
   * Makes exactly these external MCP servers the ones connected (`mcpServers` in
   * `panel.json`; only the enabled ones run). Runs in the same queue as the
   * connector changes. Resolves once servers that are no longer wanted are
   * closed; new ones are started in the background, and their tools reach every
   * connected client with `tools/list_changed` as each one becomes ready.
   * Never rejects: a server that cannot start is reported unavailable.
   */
  readonly setMcpServers: (servers: Readonly<Record<string, McpServerConfig>>) => Promise<void>;
  /** The external servers as they are now, whether or not they are serving. */
  readonly externalServers: () => readonly ExternalServerStatus[];
  /**
   * The tools served right now, for a caller that is not MCP: a connector's that
   * is switched on and up and that the rules serve, and an external server's
   * that its owner's choices and confirmations serve. Built on each call and
   * never kept, so a change of rules, consent, switches or modules shows in the
   * next one. A connector's tool is run by the engine with the live rules and the
   * shared recorder; an external server's by the hub, with its own checks. The
   * `pontix_status` tool is MCP-only and is not listed.
   */
  readonly catalogue: () => CatalogueTool[];
  readonly close: () => Promise<void>;
}

/**
 * One module that was loaded, whether or not it is being served.
 *
 * Loading and serving are different things here. Every candidate has its
 * credentials resolved up front (the environment is scrubbed once, so a module
 * switched on later could not find them afterwards), but only an enabled one
 * opens a session or calls anything upstream.
 */
interface Slot {
  /** Mutable only for `replaceModule`; always the adapter the slot's id names. */
  resolved: Resolved;
  /**
   * Per module id, for the life of the process. Switching a module off and on
   * must not hand it a fresh budget, or flipping the switch would be a way to
   * spend the upstream's patience twice.
   */
  readonly limiter: RateLimiter;
  enabled: boolean;
  /** The last start, whether it came up or not. */
  current?: StartedModule | undefined;
  retries: number;
  retryTimer?: NodeJS.Timeout | undefined;
  /**
   * The module started but its tools could not be registered (a consent change
   * was being applied), so it was taken down on purpose. Distinguishes that
   * from a module that never came up, which a consent change does not touch.
   */
  registrationFailed?: boolean | undefined;
  /**
   * The tools last registered on the connected servers, as the names joined: what
   * a change of rules is compared with. Absent until the module has registered,
   * and when the servers may not all hold the same ones.
   */
  registeredTools?: string | undefined;
}

export async function startModules(
  adapters: readonly Adapter<AdapterSession>[],
  given: ServeOptions = {},
): Promise<StartedModules> {
  // Everything but the consent stays as it was handed in; the consent is read
  // through this object each time a tool is registered or reported, so a change
  // reaches sessions opened afterwards without anything being rebuilt.
  let consent: ThirdPartyConsent = given.thirdPartyConsent ?? {};
  // Live in the same way, and for the same reason: a call decides against this
  // object, so a rule changed or removed applies to a tool that is still held.
  let permissions: PermissionPolicy | undefined = given.permissions;
  // One browser for the whole server, made from the host environment (where
  // PONTIX_LOGIN_CDP_URL and PONTIX_LOGIN_BROWSER live) and not from a module's
  // credential env. Nothing starts until a module with browserOrigins opens.
  const browsers = new BrowserPool(given.env ?? process.env);
  const options: ServeOptions = {
    ...given,
    get thirdPartyConsent() {
      return consent;
    },
    get permissions() {
      return permissions;
    },
  };

  if (adapters.length === 0 && given.allowEmpty !== true) {
    throw new PontixError("invalid_input", "No modules to serve. Install one, or name one to serve.");
  }

  // Files past their retention go at start as well as, at most once an hour,
  // when a file is saved, so a server that stores nothing for a week still
  // frees the disk. Not awaited: it is housekeeping, and it never throws.
  void options.files?.sweep();

  const env = options.env ?? process.env;
  // Read once, outside every module's failure boundary: a malformed rate limit
  // is server-wide misconfiguration, not one connector being unavailable.
  const requestsPerMinute = options.requestsPerMinute ?? readRequestsPerMinute(env);

  // Resolve every module's credentials before any adapter code runs, then take
  // them out of the environment. One process means one `process.env`, where
  // `resolveCredentials` is a convention an adapter could simply ignore; after
  // this, no module can read any credential from it — not another's, not its own.
  // Opened once, outside every module's failure boundary: a store that cannot
  // be read is server-wide misconfiguration, not one connector being
  // unavailable, and the diagnostic has to say so — otherwise every module
  // reports "missing credentials" and points at the wrong thing.
  const store = openStore(options);
  if (store.problem !== undefined) {
    // Said before any module starts, and that ordering is the point: a module
    // whose credentials were in the store reports "missing credentials", which
    // is true and useless. Whoever reads this log needs the cause first.
    reportStoreProblem(store.problem, options.logLevel);
  }

  const resolved = adapters.map((adapter) => resolve(adapter, env, store.source));
  scrubDeclaredCredentials(adapters, env);

  // Said once, before any module starts: an operator who typed a name meant to
  // open something, and a warning is the lowest level that is still read.
  // A warning, not a refusal to start — the name may belong to a module the
  // panel has switched off, and that is not a reason to take the rest down.
  const unmatched = unmatchedWriteGrants(adapters, options);
  if (unmatched.length > 0) {
    createLogger(options.logLevel ?? "info", "pontix").warn(
      "allowWrites names no installed module and no known tool, so it opens nothing",
      { names: unmatched.join(", ") },
    );
  }

  const logger = createLogger(options.logLevel ?? "info", "pontix");
  // The audit lives next to the status file, in the same state directory, and
  // exists only when there is one: a bare library call writes nothing.
  const audit =
    options.statusFile === undefined
      ? undefined
      : new AuditLog(join(dirname(options.statusFile), "audit.jsonl"), {
          logger,
          ...(options.auditMaxBytes === undefined ? {} : { maxBytes: options.auditMaxBytes }),
        });
  const reporter =
    options.statusFile === undefined
      ? undefined
      : new StatusReporter(options.statusFile, {
          allowThirdPartyData: options.allowThirdPartyData === true,
          allowWrites: options.allowWrites ?? false,
          audit,
        });

  const slots = new Map<string, Slot>(
    resolved.map((entry) => [
      entry.adapter.id,
      { resolved: entry, limiter: new RateLimiter(requestsPerMinute), enabled: false, retries: 0 },
    ]),
  );
  // Said once per rule: a rule that names a tool its connector does not have
  // matches nothing, which is a typo the operator would otherwise never hear of.
  // Asked again when the rules or the loaded connectors change, and only what
  // was not said before is said.
  const saidUnmatched = new Set<string>();
  const warnUnmatchedRules = (): void => {
    const fresh = unmatchedRuleTools([...slots.values()].map((slot) => slot.resolved.adapter), permissions).filter((rule) => !saidUnmatched.has(rule));
    for (const rule of fresh) saidUnmatched.add(rule);
    if (fresh.length > 0) {
      logger.warn("a permissions rule names a tool its connector does not have, so it matches nothing", { rules: fresh.join(", ") });
    }
  };
  warnUnmatchedRules();
  // The accounts of the modules serving now. Handed to the credential watcher
  // as it is and changed in place, so it always reloads what is serving.
  const accounts = new Map<string, ModuleAccounts>();
  // Every server a client is connected to, with the tools each module put on
  // it: the handles are how a module is taken back off a server that is
  // already talking to somebody.
  const connected = new Map<McpServer, Map<string, RegisteredTool[]>>();

  /** Only what is enabled: a module switched off has no business in the status. */
  const currentModules = (): ModuleStatus[] =>
    [...slots.values()].flatMap((slot) => (slot.enabled && slot.current !== undefined ? [slot.current.status] : []));

  // External MCP servers: a second kind of module, served next to connectors.
  // Their tools are not registered on each `McpServer`; each request reads the
  // hub (see proxy-handlers.ts), so the hub only has to say when that changed.
  const mcpRoot = options.mcpServersDir ?? mcpServersDir(env);
  const hub = new ExternalHub({
    logger,
    options,
    reporter,
    // What a proxied tool may not be called: a connector's tool, or our own.
    reserved: () => new Set([...currentModules().flatMap((module) => module.tools), qualifiedToolName("pontix", "status")]),
    memory: mcpRoot === undefined ? undefined : fileReadOnlyMemory(mcpRoot),
    onStatus: () => reporter?.mcpServers(hub.statuses()),
    onChange: () => {
      for (const server of connected.keys()) server.sendToolListChanged();
    },
    createSupervisor: options.mcpSupervisors ?? externalSupervisors({
      rootDir: mcpRoot,
      logger,
      resolveSecret: mcpSecretResolver(options, (id) => slots.has(id), logger),
      oauthStore: mcpOAuthStore(options, (id) => slots.has(id)),
    }),
  });

  let closed = false;
  // False while the first set is being brought up: a module that fails then is
  // reported as it always was, and retrying is for modules switched on later.
  let running = false;

  // One change at a time. Two overlapping ones (the panel flips a switch while
  // a retry is mid-login) would otherwise both start the same module.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    // Whatever the job changed about connector tools may have taken a proxied
    // name or given one back, so what clients are offered is checked after each.
    const result = queue
      .then(job)
      .finally(() => hub.connectorsChanged(new Set(slots.keys())))
      .finally(() => hub.announce());
    queue = result.catch(() => undefined);
    return result;
  };

  const bringUp = async (slot: Slot): Promise<void> => {
    // Reopened for a module switched on later: the store the server started
    // with holds the passwords of that moment, and the panel may have changed
    // one since. At startup it is the very store just opened.
    let source = slot.resolved.store;
    if (running) {
      const reopened = openStore(options);
      if (reopened.problem === undefined) source = reopened.source;
      else reportStoreProblem(reopened.problem, options.logLevel);
    }
    slot.registrationFailed = false;
    const { store: _startup, ...bare } = slot.resolved;
    const entry: Resolved = source === undefined ? bare : { ...bare, store: source };
    const started = await start(entry, slot.limiter, options, reporter, () => reporter?.modules(currentModules()), browsers);

    if (closed) {
      await started.accounts?.close();
      return;
    }
    slot.current = started;
    if (started.register === undefined || started.accounts === undefined) return;

    accounts.set(slot.resolved.adapter.id, started.accounts);
    slot.registeredTools = servedToolNames(slot.resolved.adapter, options).join("\0");
    try {
      for (const [server, handles] of connected) {
        handles.set(slot.resolved.adapter.id, started.register(server));
      }
    } catch (error) {
      // Not thrown: this also runs from a retry timer, where nobody would catch
      // it. The module is down and visibly so, and the retry goes on.
      await failRegistration(slot, error);
    }
  };

  /**
   * A module whose tools could not be registered is taken down, never left with
   * a partial set and never put back on what it served before: after a consent
   * change that old set may hold a tool the operator has just revoked. Every
   * handle it has on any server is removed, its accounts are retired, and it is
   * reported unavailable with the reason; the retry timer and the next consent
   * change are what bring it back.
   */
  const failRegistration = async (slot: Slot, error: unknown): Promise<void> => {
    const id = slot.resolved.adapter.id;
    const { current } = slot;
    for (const handles of connected.values()) {
      for (const handle of handles.get(id) ?? []) handle.remove();
      handles.delete(id);
    }
    accounts.delete(id);
    const problem = `its tools could not be registered: ${describeError(error)}`;
    logger.warn("module unavailable", { adapter: id, problem });
    if (current !== undefined) {
      const status: ModuleStatus = {
        ...current.status,
        state: "unavailable",
        tools: [],
        problem,
        accounts: current.status.accounts.map((account) => ({ ...account, state: "unavailable", problem })),
      };
      slot.current = { status };
    }
    slot.registrationFailed = true;
    // Never let retiring the old accounts stop the rest of an apply or a retry.
    try {
      await current?.accounts?.retire();
    } catch (retireError) {
      logger.warn("could not retire accounts", { adapter: id, problem: describeError(retireError) });
    }
  };

  const takeDown = async (slot: Slot): Promise<void> => {
    const id = slot.resolved.adapter.id;
    const { current } = slot;
    slot.enabled = false;
    slot.current = undefined;
    slot.retries = 0;
    clearTimeout(slot.retryTimer);
    accounts.delete(id);
    // Removing a tool tells the client, which is the whole point: `remove`
    // sends `tools/list_changed` on a server that is connected.
    for (const handles of connected.values()) {
      for (const handle of handles.get(id) ?? []) handle.remove();
      handles.delete(id);
    }
    // After the tools are gone, so nothing new can start; a call already
    // running still finishes against a live session.
    await current?.accounts?.retire();
  };

  /** A fresh retry budget for a slot that just went down. */
  const restartRetries = (slot: Slot): void => {
    clearTimeout(slot.retryTimer);
    slot.retries = 0;
    scheduleRetry(slot);
  };

  const applyChoices = async (): Promise<void> => {
    // Compared with what each module's tools were really registered with, not
    // with the last policy: A, then B (a module registers under B), then A would
    // otherwise find "nothing changed" and leave that module on B's tools.
    // Modules to start again run after every running module has its tools
    // changed: a start can be slow, and a revoke must not wait behind it.
    const revive: Slot[] = [];
    try {
      for (const slot of slots.values()) {
        const { adapter } = slot.resolved;
        if (!slot.enabled || closed) continue;
        if (slot.registrationFailed === true && slot.current?.register === undefined) {
          // Down because of an earlier change: the file's consent is what the
          // operator wants now, so start it again against it, diff or not.
          revive.push(slot);
          continue;
        }
        if (slot.current?.register === undefined) continue;
        const after = servedToolNames(adapter, options).join("\0");
        if (slot.registeredTools === after) continue;
        slot.registeredTools = after;
        // Taken back and registered again rather than patched per tool: the
        // handles are what remove them, and the SDK says so to each client.
        try {
          for (const [server, handles] of connected) {
            for (const handle of handles.get(adapter.id) ?? []) handle.remove();
            handles.delete(adapter.id);
            handles.set(adapter.id, slot.current.register(server));
          }
        } catch (error) {
          // One module failing must not stop the others from being applied.
          await failRegistration(slot, error);
          restartRetries(slot);
        }
      }
      // Report the changed tools now, not only once a slow restart is done.
      if (revive.length > 0) reporter?.modules(currentModules());
      for (const slot of revive) {
        if (closed || !slot.enabled) continue;
        clearTimeout(slot.retryTimer);
        slot.retries = 0;
        await bringUp(slot);
        if (slot.current?.register === undefined) scheduleRetry(slot);
      }
    } finally {
      reporter?.modules(currentModules());
    }
  };

  const replace = async (slot: Slot, adapter: Adapter<AdapterSession>): Promise<void> => {
    if (closed || slot.resolved.adapter === adapter) return;
    const previous = slot.resolved;
    const wasEnabled = slot.enabled;
    const wasServing = slot.current?.register !== undefined;

    // Resolved before anything is taken down, so that a version that cannot be
    // used leaves the running one exactly as it was. The credentials this
    // module was started with were scrubbed from the environment, so they are
    // read back from what was kept for it. A field the new version declares
    // that the old one did not is still in the environment and is picked up.
    // The store is the one the slot was resolved with. The write-grant warning
    // computed at startup is not repeated: it is advice about a typo, and what a
    // grant opens is decided each time a tool is registered, against these tools.
    let next: Resolved;
    try {
      next = resolve(adapter, { ...env, ...previous.env }, previous.store);
    } catch (error) {
      throw new PontixError(
        "invalid_input",
        `Cannot switch module "${slot.resolved.adapter.id}" to the new version: ${describeError(error)}. The running version is untouched.`,
      );
    }
    if (wasEnabled && wasServing && next.error !== undefined) {
      throw new PontixError(
        "auth_required",
        `Cannot switch module "${adapter.id}" to the new version: ${describeError(next.error)}. The running version is untouched.`,
      );
    }

    if (wasEnabled) await takeDown(slot);
    slot.resolved = next;
    // A new adapter is a new start: the retries counted so far belonged to the
    // one that is gone.
    slot.retries = 0;
    clearTimeout(slot.retryTimer);
    if (!wasEnabled) {
      scrubDeclaredCredentials([adapter], env);
      return;
    }
    slot.enabled = true;
    await bringUp(slot);
    if (slot.current?.register === undefined && wasServing && !closed) {
      // The new version came down on start and the old one was serving, so it
      // is the version that is at fault: put the old one back rather than leave
      // the module off until somebody notices. Not scrubbed, so a later attempt
      // at the same version can still read what it declared.
      const problem = slot.current?.status.problem ?? "unknown";
      await takeDown(slot);
      slot.resolved = previous;
      slot.enabled = true;
      await bringUp(slot);
      reporter?.modules(currentModules());
      if (slot.current?.register === undefined) scheduleRetry(slot);
      throw new PontixError(
        "upstream_unavailable",
        `Module "${adapter.id}" did not start on the new version (${problem}); ${
          slot.current?.register === undefined ? "the previous version could not be restored either and is being retried" : "the previous version was restored"
        }.`,
      );
    }
    scrubDeclaredCredentials([adapter], env);
    reporter?.modules(currentModules());
    if (slot.current?.register === undefined) scheduleRetry(slot);
  };

  /**
   * The declared variables a removed module was started with, as they were in
   * the environment before the scrub (`Resolved.env`: never a value from the
   * credential store). Adding scrubs them, so adding the same module again
   * (uninstalled and installed once more) would otherwise find nothing.
   *
   * Precedence on a re-add, lowest first: this snapshot, then whatever the
   * environment holds now, and the credential store, opened afresh, still wins
   * over both as it always does. So a password saved after the uninstall, or a
   * variable set since, is never overridden by an older remembered value.
   */
  const removedEnv = new Map<string, NodeJS.ProcessEnv>();

  const add = async (adapter: Adapter<AdapterSession>): Promise<void> => {
    if (closed || slots.has(adapter.id)) return;
    // The store is opened afresh: the one the server started with holds the
    // passwords of that moment, and this module's may have been saved since.
    const opened = openStore(options);
    if (opened.problem !== undefined) reportStoreProblem(opened.problem, options.logLevel);
    const entry = resolve(adapter, { ...removedEnv.get(adapter.id), ...env }, opened.problem === undefined ? opened.source : undefined);
    scrubDeclaredCredentials([adapter], env);
    slots.set(adapter.id, { resolved: entry, limiter: new RateLimiter(requestsPerMinute), enabled: false, retries: 0 });
  };

  const remove = async (id: string): Promise<void> => {
    const slot = slots.get(id);
    if (slot === undefined) return;
    await takeDown(slot);
    removedEnv.set(id, slot.resolved.env);
    slots.delete(id);
    reporter?.modules(currentModules());
  };

  const scheduleRetry = (slot: Slot): void => {
    if (closed || !running || !slot.enabled || slot.retries >= MAX_RETRIES) return;
    slot.retries += 1;
    const gap = Math.min(POLL_MS * 2 ** slot.retries, MAX_RETRY_MS);
    slot.retryTimer = setTimeout(() => {
      void enqueue(async () => {
        if (closed || !slot.enabled || slot.current?.register !== undefined) return;
        await bringUp(slot);
        reporter?.modules(currentModules());
        scheduleRetry(slot);
      });
    }, gap);
    // Unreferenced, like the credential poll: a stdio server exits with its
    // client, and a retry timer must not keep it from doing so.
    slot.retryTimer.unref();
  };

  const apply = async (ids: readonly string[]): Promise<void> => {
    const wanted = new Set(ids);
    for (const slot of slots.values()) {
      if (slot.enabled && !wanted.has(slot.resolved.adapter.id)) await takeDown(slot);
    }
    // Newly named, or named and still not up: asking again is how a module
    // that was unavailable gets another chance without waiting for its retry.
    const toStart = [...slots.values()].filter(
      (slot) => wanted.has(slot.resolved.adapter.id) && (!slot.enabled || slot.current?.register === undefined),
    );
    for (const slot of toStart) {
      clearTimeout(slot.retryTimer);
      slot.retries = 0;
      slot.enabled = true;
    }
    // Concurrently, deliberately: each module has its own limiter and its own
    // upstream, and sequentially two unreachable services would push startup past
    // the client's own initialize timeout before the transport was ever connected.
    await Promise.all(toStart.map((slot) => bringUp(slot)));
    reporter?.modules(currentModules());
    for (const slot of toStart) if (slot.current?.register === undefined) scheduleRetry(slot);
  };

  const initial = options.enabled ?? [...slots.keys()];
  await enqueue(() => apply(initial));
  await enqueue(() => hub.setServers(options.mcpServers ?? {}, new Set(slots.keys())));
  running = true;

  const stillServing = [...slots.values()].filter((slot) => slot.current?.register !== undefined);
  if (stillServing.length === 0 && initial.some((id) => slots.has(id))) {
    // Not a startup failure: an MCP client that is handed "server failed" cannot
    // see why, while a server that is up answers `pontix_status` with each
    // module's problem. The same as the HTTP hub, where the panel switches a
    // module on before its credentials are in. The reason goes to stderr too,
    // for whoever reads the client's MCP log, and each module is retried.
    logger.warn("no module could start; serving pontix_status only. Ask pontix_status for details", {
      modules: currentModules()
        .map((m) => `${m.id}: ${m.problem ?? "unknown"}`)
        .join("; "),
    });
  }

  // A password changed in the panel reaches a server that is already running,
  // so editing one is not a reason to restart an MCP client. The module stays
  // registered and its tools do not change; only the session behind them does.
  // A module that never came up is retried a bounded number of times, then
  // waits. A sign-in completed in the panel after that writes the store, so a
  // change to it starts the retries over: without this, the token sits in the
  // store and the module stays unavailable until the server is restarted.
  const retryUnavailable = (): void => {
    // A secret saved in the panel is what an external server that gave up was waiting for.
    hub.retryUnavailable();
    for (const slot of slots.values()) {
      if (!slot.enabled || slot.current?.register !== undefined) continue;
      clearTimeout(slot.retryTimer);
      slot.retries = 0;
      void enqueue(async () => {
        if (closed || !slot.enabled || slot.current?.register !== undefined) return;
        await bringUp(slot);
        reporter?.modules(currentModules());
        if (slot.current?.register === undefined) scheduleRetry(slot);
      });
    }
  };
  const stopWatching = watchCredentials(
    accounts,
    options,
    logger,
    () => reporter?.modules(currentModules()),
    retryUnavailable,
  );

  /** A slot's tools as catalogue entries, under the condition `build` registers a module: on, and up. */
  const servedTools = (slot: Slot): CatalogueTool[] =>
    slot.enabled && slot.current?.accounts !== undefined && slot.current.register !== undefined
      ? connectorCatalogue(slot.resolved.adapter, slot.current.accounts, options, reporter)
      : [];

  return {
    modules: currentModules,
    setEnabled: (ids) => (closed ? Promise.resolve() : enqueue(() => apply(ids))),
    // Set before queueing: a withdrawn consent or a new deny must not wait behind
    // a slow module start. The queued job only reconciles what is registered, to
    // whatever the live values are by then, so two quick calls end on the last.
    setThirdPartyConsent: (next) => {
      if (closed) return Promise.resolve();
      consent = next;
      return enqueue(applyChoices);
    },
    setPermissions: (next) => {
      if (closed) return Promise.resolve();
      permissions = next;
      warnUnmatchedRules();
      return enqueue(applyChoices);
    },
    replaceModule: (id, adapter) => {
      const slot = slots.get(id);
      if (slot === undefined) {
        return Promise.reject(new PontixError("invalid_input", `Cannot replace module "${id}": it is not loaded.`));
      }
      if (adapter.id !== id) {
        return Promise.reject(
          new PontixError("invalid_input", `Cannot replace module "${id}" with an adapter whose id is "${adapter.id}".`),
        );
      }
      return closed
        ? Promise.resolve()
        : enqueue(async () => {
            await replace(slot, adapter);
            warnUnmatchedRules();
          });
    },
    addModule: (adapter) =>
      closed
        ? Promise.resolve()
        : enqueue(async () => {
            await add(adapter);
            warnUnmatchedRules();
          }),
    removeModule: (id) => (closed ? Promise.resolve() : enqueue(() => remove(id))),
    setMcpServers: (servers) => (closed ? Promise.resolve() : enqueue(() => hub.setServers(servers, new Set(slots.keys())))),
    externalServers: () => hub.statuses(),
    catalogue: () => {
      const tools = [...slots.values()].flatMap((slot) => {
        const current = slot.current;
        return servedTools(slot).map((tool) => ({
          ...tool,
          // Found again by name when its module changed since it was listed: an
          // entry held across that must not run the old version, nor a module
          // that was switched off. An external tool is looked up the same way.
          invoke: (raw: unknown, caller?: Caller) => {
            const live = slots.get(tool.moduleId);
            if (live === slot && slot.enabled && slot.current === current) return tool.invoke(raw, caller);
            const now = live === undefined ? undefined : servedTools(live).find((candidate) => candidate.name === tool.name);
            return now === undefined
              ? Promise.resolve(failure(new PontixError("upstream_changed", `The tool ${tool.name} is no longer offered.`), "unknown_tool"))
              : now.invoke(raw, caller);
          },
        }));
      });
      // The hub leaves out any name a connector or `pontix_status` holds.
      return [...tools, ...hub.catalogue()];
    },
    build: () => {
      const server = new McpServer({ name: "pontix", version: options.version ?? "0.0.0" });
      const handles = new Map<string, RegisteredTool[]>();
      for (const slot of slots.values()) {
        if (slot.enabled && slot.current?.register !== undefined) {
          // The live rules may be ahead of what the other servers were registered
          // with. The module then has no one answer to compare with, so the
          // reconcile that is already queued registers it again everywhere.
          if (servedToolNames(slot.resolved.adapter, options).join("\0") !== slot.registeredTools) slot.registeredTools = undefined;
          handles.set(slot.resolved.adapter.id, slot.current.register(server));
        }
      }
      registerStatusTool(server, currentModules, () => hub.statuses());
      installProxyHandlers(server, hub);
      connected.set(server, handles);
      // Forgotten when its client goes: a server nobody is connected to has no
      // use for a tool added or removed, and keeping it would be a leak per
      // HTTP session. Set before the caller connects, which wraps this.
      server.server.onclose = () => {
        connected.delete(server);
      };
      // The client sent `notifications/initialized`: the handshake is done. Not
      // earlier, so a request that was refused or never finished initialising
      // is not a connection, and `getClientVersion` holds the name by now.
      server.server.oninitialized = () => {
        reporter?.clientConnected(server.server.getClientVersion()?.name);
      };
      return server;
    },
    close: async () => {
      closed = true;
      stopWatching();
      for (const slot of slots.values()) clearTimeout(slot.retryTimer);
      // Settled, so one module that refuses to close cannot keep the others
      // from closing — nor keep the process from exiting.
      await Promise.allSettled([...[...slots.values()].map((slot) => slot.current?.accounts?.close()), hub.close()]);
      await browsers.close().catch(() => undefined);
      await audit?.drain();
    },
  };
}

/**
 * Starts the modules and builds one server for one client. The stdio case.
 */
export async function buildServer(
  adapters: readonly Adapter<AdapterSession>[],
  options: ServeOptions = {},
): Promise<{
  server: McpServer;
  close: () => Promise<void>;
  modules: () => readonly ModuleStatus[];
  setEnabled: StartedModules["setEnabled"];
  setThirdPartyConsent: StartedModules["setThirdPartyConsent"];
  setPermissions: StartedModules["setPermissions"];
  replaceModule: StartedModules["replaceModule"];
  addModule: StartedModules["addModule"];
  removeModule: StartedModules["removeModule"];
  setMcpServers: StartedModules["setMcpServers"];
  externalServers: StartedModules["externalServers"];
  catalogue: StartedModules["catalogue"];
}> {
  const started = await startModules(adapters, options);
  return { server: started.build(), modules: started.modules, close: started.close,
    setEnabled: started.setEnabled,
    setThirdPartyConsent: started.setThirdPartyConsent,
    setPermissions: started.setPermissions,
    replaceModule: started.replaceModule,
    addModule: started.addModule,
    removeModule: started.removeModule,
    setMcpServers: started.setMcpServers,
    externalServers: started.externalServers,
    catalogue: started.catalogue,
  };
}
