import { describe, expect, it } from "vitest";
import type { InstallResult, ModulesAnswer } from "./api.js";
import type { CatalogItem, ConnectAnswer, GuideAnswer, PanelModule, Section } from "./contract.js";
import { createGuideController, POLL_MS, type GuideDeps, type GuideFocus } from "./guide-controller.js";
import { EXAMPLE_ID, WAIT_ID } from "./guide-connect.js";
import { emptyState, stringsFor, type AppState } from "./state.js";

const catalogItem = (id: string): CatalogItem => ({
  id,
  name: id,
  category: "transport",
  status: "installable",
  package: `@pontix/adapter-${id}`,
  installed: false,
  install: { kind: "layer", package: `@pontix/adapter-${id}`, version: "0.1.0" },
});
const mod = (id: string, enabled: boolean): PanelModule => ({ id, displayName: id, enabled }) as PanelModule;

interface Setup {
  readonly state: AppState;
  readonly controller: ReturnType<typeof createGuideController>;
  readonly log: {
    installs: string[];
    enables: string[];
    paints: { body: string; focus: GuideFocus }[];
    patches: Record<string, string>;
    said: string[];
    left: Section[];
    toasts: string[];
    refreshes: number;
    finished: number;
    forgot: number;
    polls: number;
    stops: number;
  };
  /** Runs one tick of the timer the controller asked for. */
  tick(): Promise<void>;
  readonly timer: { running: boolean };
  visible: { value: boolean };
  guideAnswer: { value: GuideAnswer | null };
}

function setup(over: Partial<GuideDeps["api"]> = {}, init: Partial<AppState> = {}): Setup {
  const state: AppState = { ...emptyState("en"), token: "csrf", catalog: [catalogItem("fuel"), catalogItem("renfe")], ...init };
  const log: Setup["log"] = { installs: [], enables: [], paints: [], patches: {}, said: [], left: [], toasts: [], refreshes: 0, finished: 0, forgot: 0, polls: 0, stops: 0 };
  const timer = { running: false };
  let tickFn: (() => void) | undefined;
  const visible = { value: true };
  const guideAnswer: { value: GuideAnswer | null } = { value: { pending: true, connection: { supported: true } } };
  const ok = (live = true): InstallResult => ({ ok: true, version: "0.1.0", live });

  const deps: GuideDeps = {
    state,
    t: () => stringsFor(state),
    api: {
      install: async (id) => {
        log.installs.push(id);
        return ok();
      },
      enable: async (id): Promise<ModulesAnswer> => {
        log.enables.push(id);
        return { modules: [...state.modules.filter((m) => m.id !== id), mod(id, true)] };
      },
      loadModules: async () => state.modules,
      loadConnect: async (): Promise<ConnectAnswer> => ({ available: true, url: "http://localhost:7800/mcp", token: "tok" }),
      loadGuide: async () => {
        log.polls += 1;
        return guideAnswer.value;
      },
      finish: async () => {
        log.finished += 1;
        return true;
      },
      ...over,
    },
    paint: (markup, focus) => log.paints.push({ body: markup.body, focus }),
    patch: (id, markup) => {
      log.patches[id] = markup;
    },
    announce: (text) => log.said.push(text),
    every: (_ms, tickNow) => {
      tickFn = tickNow;
      timer.running = true;
      return () => {
        timer.running = false;
        log.stops += 1;
      };
    },
    visible: () => visible.value,
    leave: (section) => log.left.push(section),
    forgetConnect: () => {
      log.forgot += 1;
      state.connect = null;
    },
    toast: (message) => log.toasts.push(message),
    refresh: () => {
      log.refreshes += 1;
    },
  };
  const controller = createGuideController(deps);
  return {
    state,
    controller,
    log,
    timer,
    visible,
    guideAnswer,
    tick: async () => {
      tickFn?.();
      await new Promise((done) => setTimeout(done, 0));
    },
  };
}

const lastBody = (s: Setup): string => s.log.paints.at(-1)?.body ?? "";

describe("opening the guide", () => {
  it("shows step 1 with nothing ticked and moves focus to the step's heading", () => {
    const s = setup();
    s.controller.open();
    expect(s.state.guide).toMatchObject({ active: true, step: 1, selected: [], running: false });
    expect(s.log.paints.at(-1)?.focus).toBe("heading");
    expect(lastBody(s)).toContain("What do you want to connect?");
    expect(s.log.installs).toEqual([]);
  });
});

describe("installing the chosen connectors", () => {
  it("installs and turns on only what is ticked, one at a time, and shows each as done", async () => {
    const s = setup();
    s.controller.open();
    s.controller.toggle("renfe", true);
    await s.controller.install();
    expect(s.log.installs).toEqual(["renfe"]);
    expect(s.log.enables).toEqual(["renfe"]);
    expect(s.state.guide.progress).toEqual({ renfe: { phase: "done" } });
    expect(s.state.catalog.find((entry) => entry.id === "renfe")?.installed).toBe(true);
    expect(s.state.modules.find((entry) => entry.id === "renfe")?.enabled).toBe(true);
    expect(s.log.said).toContain("Renfe is installed and on.".replace("Renfe", "renfe"));
    expect(s.log.said.at(-1)).toBe("1 of 1 done.");
    expect(s.log.paints.at(-1)?.focus).toBe("next");
  });

  it("does nothing when nothing is ticked", async () => {
    const s = setup();
    s.controller.open();
    await s.controller.install();
    expect(s.log.installs).toEqual([]);
  });

  it("does not run twice at once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const s = setup({
      install: async (id) => {
        s.log.installs.push(id);
        await gate;
        return { ok: true, version: "1", live: true };
      },
    });
    s.controller.open();
    s.controller.toggle("fuel", true);
    const first = s.controller.install();
    const second = s.controller.install();
    release();
    await Promise.all([first, second]);
    expect(s.log.installs).toEqual(["fuel"]);
  });

  it("installs one ticked after an earlier run, without repeating that run", async () => {
    const s = setup();
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    expect(lastBody(s)).not.toContain("data-guide-install");
    s.controller.toggle("renfe", true);
    expect(lastBody(s)).toMatch(/data-guide-install>/);
    await s.controller.install();
    expect(s.log.installs).toEqual(["fuel", "renfe"]);
  });

  it("finishes the run after Skip, and tells the panel instead of the hidden guide", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const s = setup({ install: async () => (await gate, { ok: true, version: "1", live: true }) });
    s.controller.open();
    s.controller.toggle("fuel", true);
    const run = s.controller.install();
    await s.controller.leave("modules");
    const paints = s.log.paints.length;
    const said = s.log.said.length;
    release();
    await run;
    expect(s.log.enables).toEqual(["fuel"]);
    expect(s.log.paints.length).toBe(paints);
    expect(s.log.said.length).toBe(said);
    expect(s.log.refreshes).toBe(1);
    expect(s.log.toasts).toEqual(["fuel is installed and on."]);
  });

  it("stops the run on sign-out and touches nothing afterwards", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const s = setup({ install: async () => (await gate, { ok: true, version: "1", live: true }) });
    s.controller.open();
    s.controller.toggle("fuel", true);
    const run = s.controller.install();
    s.controller.reset();
    release();
    await run;
    expect(s.log.enables).toEqual([]);
    expect(s.state.guide.progress).toEqual({});
    expect(s.log.toasts).toEqual([]);
  });

  it("keeps the others when one fails, with a plain error for that one", async () => {
    const s = setup({
      install: async (id) => (id === "fuel" ? { ok: false, error: "registry_unavailable", message: "raw npm words" } : { ok: true, version: "1", live: true }),
    });
    s.controller.open();
    s.controller.toggle("fuel", true);
    s.controller.toggle("renfe", true);
    await s.controller.install();
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "failed", stage: "install", error: "registry_unavailable" });
    expect(s.state.guide.progress["renfe"]).toEqual({ phase: "done" });
    expect(s.log.enables).toEqual(["renfe"]);
    const body = lastBody(s);
    expect(body).toContain("Pontix could not reach the connector catalog.");
    expect(body).not.toContain("raw npm words");
    expect(body).toContain('data-guide-retry="fuel"');
  });

  it("retries only the connector that failed, and only the half that failed", async () => {
    let fuelAttempts = 0;
    const s = setup({
      install: async (id) => {
        s.log.installs.push(id);
        if (id === "fuel") {
          fuelAttempts += 1;
          return fuelAttempts === 1 ? { ok: false, error: "network" } : { ok: true, version: "1", live: true };
        }
        return { ok: true, version: "1", live: true };
      },
    });
    s.controller.open();
    s.controller.toggle("fuel", true);
    s.controller.toggle("renfe", true);
    await s.controller.install();
    s.log.installs.length = 0;
    s.log.enables.length = 0;
    await s.controller.retry("fuel");
    expect(s.log.installs).toEqual(["fuel"]);
    expect(s.log.enables).toEqual(["fuel"]);
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "done" });
    expect(s.state.guide.progress["renfe"]).toEqual({ phase: "done" });
  });

  it("retries only turning it on when the install itself worked", async () => {
    let enableAttempts = 0;
    const s = setup({
      enable: async (id) => {
        enableAttempts += 1;
        if (enableAttempts === 1) throw new Error("config unreadable");
        return { modules: [mod(id, true)] };
      },
    });
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "failed", stage: "enable", error: "enable" });
    expect(lastBody(s)).toContain("It was installed, but turning it on failed.");
    s.log.installs.length = 0;
    await s.controller.retry("fuel");
    expect(s.log.installs).toEqual([]);
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "done" });
  });

  it("treats a connector that is already installed as installed and goes on to turn it on", async () => {
    const s = setup({ install: async () => ({ ok: false, error: "already_installed" }) });
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "done" });
  });

  it("turns on a connector that was installed but off without installing it again", async () => {
    const s = setup({}, { modules: [mod("fuel", false)] });
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    expect(s.log.installs).toEqual([]);
    expect(s.log.enables).toEqual(["fuel"]);
  });

  it("says a restart is needed when the install is not live, and does not claim it is on", async () => {
    const s = setup({ install: async () => ({ ok: true, version: "1", live: false }) });
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "restart" });
    expect(s.log.enables).toEqual([]);
  });

  it("treats an unreachable panel as a failure of that connector", async () => {
    const s = setup({
      install: async () => {
        throw new Error("offline");
      },
    });
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    expect(s.state.guide.progress["fuel"]).toEqual({ phase: "failed", stage: "install", error: "network" });
  });

  it("lets the person go on without installing, and nothing was installed", async () => {
    const s = setup();
    s.controller.open();
    await s.controller.toStep2();
    expect(s.state.guide.step).toBe(2);
    expect(s.log.installs).toEqual([]);
  });

  it("will not move on while a run is going", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const s = setup({
      install: async () => {
        await gate;
        return { ok: true, version: "1", live: true };
      },
    });
    s.controller.open();
    s.controller.toggle("fuel", true);
    const running = s.controller.install();
    await s.controller.toStep2();
    expect(s.state.guide.step).toBe(1);
    release();
    await running;
  });
});

describe("step 2", () => {
  it("asks for the connection details when it opens, and never before", async () => {
    let asked = 0;
    const s = setup({
      loadConnect: async () => {
        asked += 1;
        return { available: true, url: "http://localhost:7800/mcp", token: "tok" };
      },
    });
    s.controller.open();
    expect(asked).toBe(0);
    await s.controller.toStep2();
    expect(asked).toBe(1);
    expect(s.state.connect).toMatchObject({ available: true });
    expect(s.log.paints.map((paint) => paint.focus).slice(-2)).toEqual(["heading", "keep"]);
  });

  it("drops the token on Back, and on Finish", async () => {
    const s = setup();
    s.controller.open();
    await s.controller.toStep2();
    s.controller.back();
    expect(s.state.connect).toBeNull();
    expect(s.state.guide.step).toBe(1);
    await s.controller.toStep2();
    await s.controller.leave("modules");
    expect(s.state.connect).toBeNull();
    expect(s.log.forgot).toBeGreaterThanOrEqual(2);
  });

  it("keeps what was installed when going back", async () => {
    const s = setup();
    s.controller.open();
    s.controller.toggle("fuel", true);
    await s.controller.install();
    await s.controller.toStep2();
    s.controller.back();
    expect(lastBody(s)).toContain("Installed and on.");
  });

  it("does not keep a token that arrives after the person left the step", async () => {
    let release!: (answer: ConnectAnswer) => void;
    const slow = new Promise<ConnectAnswer>((done) => (release = done));
    const s = setup({ loadConnect: () => slow });
    s.controller.open();
    const opening = s.controller.toStep2();
    s.controller.back();
    release({ available: true, url: "http://localhost:7800/mcp", token: "late" });
    await opening;
    expect(s.state.connect).toBeNull();
  });
});

describe("the live signal", () => {
  async function open(s: Setup): Promise<void> {
    s.controller.open();
    await s.controller.toStep2();
    await new Promise((done) => setTimeout(done, 0));
  }

  it("starts waiting, and polls only while step 2 is open and the tab is visible", async () => {
    const s = setup();
    s.controller.open();
    expect(s.timer.running).toBe(false);
    await s.controller.toStep2();
    expect(s.timer.running).toBe(true);
    expect(POLL_MS).toBeGreaterThanOrEqual(1000);
    expect(lastBody(s)).toContain("Waiting for your AI to connect…");
    const before = s.log.polls;
    s.visible.value = false;
    await s.tick();
    expect(s.log.polls).toBe(before);
    s.visible.value = true;
    await s.tick();
    expect(s.log.polls).toBe(before + 1);
  });

  it("turns into Connected when a client connects after the step opened, and stops polling", async () => {
    const s = setup();
    s.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 100, client: "earlier" } };
    await open(s);
    expect(s.state.guide.connection).toEqual({ status: "waiting", baseline: 100 });

    s.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 250, client: "claude-code" } };
    await s.tick();
    expect(s.state.guide.connection).toEqual({ status: "connected", client: "claude-code" });
    expect(s.log.patches[WAIT_ID]).toContain("Connected (it calls itself “claude-code”)");
    expect(s.log.patches[EXAMPLE_ID]).toContain("Try asking your AI:");
    expect(s.log.said.at(-1)).toBe("Connected (it calls itself “claude-code”)");
    expect(s.timer.running).toBe(false);
  });

  it("does not count a client that connected before the step opened", async () => {
    const s = setup();
    s.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 100, client: "earlier" } };
    await open(s);
    await s.tick();
    await s.tick();
    expect(s.state.guide.connection.status).toBe("waiting");
    expect(s.log.patches[WAIT_ID]).toBeUndefined();
  });

  it("does not redraw the step on a poll that changed nothing, so focus and scroll stay put", async () => {
    const s = setup();
    await open(s);
    const paints = s.log.paints.length;
    await s.tick();
    await s.tick();
    expect(s.log.paints.length).toBe(paints);
  });

  it("says nothing false with an older server, and lets the person finish", async () => {
    const s = setup();
    s.guideAnswer.value = { pending: true, connection: { supported: false } };
    await open(s);
    expect(s.state.guide.connection).toEqual({ status: "unsupported", baseline: null });
    expect(s.log.patches[WAIT_ID]).toContain("cannot tell you when your AI connects");
    expect(s.log.patches[WAIT_ID]).not.toContain("Waiting");
    await s.controller.leave("modules");
    expect(s.log.left).toEqual(["modules"]);
    expect(s.timer.running).toBe(false);
  });

  it("stays connected after Back and Continue, without asking again", async () => {
    const s = setup();
    await open(s);
    s.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 5, client: "x" } };
    await s.tick();
    s.controller.back();
    const polls = s.log.polls;
    await s.controller.toStep2();
    expect(lastBody(s)).toContain('data-guide-conn="connected"');
    expect(s.log.polls).toBe(polls);
  });

  it("recovers when a server that was still starting begins to report", async () => {
    const s = setup();
    s.guideAnswer.value = { pending: true, connection: { supported: false } };
    await open(s);
    s.guideAnswer.value = { pending: true, connection: { supported: true } };
    await s.tick();
    expect(s.state.guide.connection.status).toBe("waiting");
    s.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 5, client: "x" } };
    await s.tick();
    expect(s.state.guide.connection).toEqual({ status: "connected", client: "x" });
  });

  it("ignores a poll that fails", async () => {
    const s = setup();
    await open(s);
    s.guideAnswer.value = null;
    await s.tick();
    expect(s.state.guide.connection.status).toBe("waiting");
  });

  it("stops polling when the person goes back, skips or finishes", async () => {
    const s = setup();
    await open(s);
    s.controller.back();
    expect(s.timer.running).toBe(false);
    await s.controller.toStep2();
    expect(s.timer.running).toBe(true);
    await s.controller.leave("modules");
    expect(s.timer.running).toBe(false);
    const polls = s.log.polls;
    await s.tick();
    expect(s.log.polls).toBe(polls);
  });

  it("stops on reset, which is what sign-out does", async () => {
    const s = setup();
    await open(s);
    s.controller.reset();
    expect(s.timer.running).toBe(false);
    expect(s.state.guide.active).toBe(false);
  });

  it("shows an example that fits a connector that is installed and on, else a general one", async () => {
    const withFuel = setup({}, { modules: [mod("fuel", true)] });
    withFuel.guideAnswer.value = { pending: true, connection: { supported: true } };
    await open(withFuel);
    withFuel.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 5, client: "c" } };
    await withFuel.tick();
    expect(withFuel.log.patches[EXAMPLE_ID]).toContain("Where is the cheapest diesel near Valencia?");

    const none = setup();
    await open(none);
    none.guideAnswer.value = { pending: true, connection: { supported: true, lastAt: 5 } };
    await none.tick();
    expect(none.log.patches[EXAMPLE_ID]).toContain("What can you do with Pontix?");
  });
});

describe("finishing", () => {
  it("records it, drops the token and opens the panel on Modules", async () => {
    const s = setup();
    s.controller.open();
    await s.controller.leave("modules");
    expect(s.log.finished).toBe(1);
    expect(s.state.guide.active).toBe(false);
    expect(s.log.left).toEqual(["modules"]);
  });

  it("skipping and following the catalog link end it the same way", async () => {
    const s = setup();
    s.controller.open();
    await s.controller.leave("catalog");
    expect(s.log.finished).toBe(1);
    expect(s.log.left).toEqual(["catalog"]);
  });

  it("opens the panel even when the server could not record it, and says so", async () => {
    const s = setup({ finish: async () => false });
    s.controller.open();
    await s.controller.leave("modules");
    expect(s.log.left).toEqual(["modules"]);
    expect(s.log.toasts).toEqual([stringsFor(s.state).guide.saveFailed]);
  });
});
