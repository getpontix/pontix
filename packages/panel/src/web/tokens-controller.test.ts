import { describe, expect, it, vi } from "vitest";
import type { CreateTokenOutcome, RevokeTokenOutcome } from "./api.js";
import { STRINGS } from "./i18n.js";
import { createErrorKey, createTokensController, type TokensDeps } from "./tokens-controller.js";
import { emptyTokensPane, type TokenRow, type TokensAnswer } from "./tokens-model.js";

const ROW: TokenRow = { id: "ab12", name: "home", createdAt: "2026-12-16T00:00:00.000Z", expired: false, scope: { modules: "*", writes: false } };
const answer = (tokens: TokenRow[] = [ROW]): TokensAnswer => ({
  state: "ok",
  baseUrl: "https://pontix.example/api/v1",
  baseUrlIsDefault: false,
  modules: [{ id: "docs", name: "docs", kind: "mcp-server", tools: [{ name: "search" }], accounts: [] }],
  tokens,
  problems: [],
});

function harness(over: Partial<TokensDeps> = {}) {
  const state = { token: "csrf", tokens: emptyTokensPane() };
  state.tokens.answer = answer();
  const calls = {
    create: vi.fn<TokensDeps["create"]>(() => Promise.resolve({ ok: true, secret: "pontix_SECRET", token: { ...ROW, id: "new1", name: "new" } } as CreateTokenOutcome)),
    revoke: vi.fn<TokensDeps["revoke"]>(() => Promise.resolve({ ok: true } as RevokeTokenOutcome)),
    load: vi.fn<TokensDeps["load"]>(() => Promise.resolve(answer())),
    toast: vi.fn(),
    redraw: vi.fn(),
    focus: vi.fn(),
    copy: vi.fn(),
  };
  const controller = createTokensController({ state, t: () => STRINGS.en, ...calls, ...over });
  return { state, calls, controller };
}

const fill = (h: ReturnType<typeof harness>) => {
  h.controller.openForm();
  h.controller.setName("  new  ");
  h.controller.setReach("all");
};

describe("the form", () => {
  it("opens empty with the focus on the name, and Cancel puts it away and back on the button", () => {
    const h = harness();
    h.state.tokens.draft.name = "left over";
    h.controller.openForm();
    expect(h.state.tokens.formOpen).toBe(true);
    expect(h.state.tokens.draft).toMatchObject({ name: "", reach: "" });
    expect(h.calls.focus).toHaveBeenLastCalledWith("name");
    h.controller.cancelForm();
    expect(h.state.tokens.formOpen).toBe(false);
    expect(h.calls.focus).toHaveBeenLastCalledWith("create");
  });

  it("does not redraw on typing, so the box keeps its place, but does on a choice", () => {
    const h = harness();
    h.controller.openForm();
    h.calls.redraw.mockClear();
    h.controller.setName("ho");
    expect(h.calls.redraw).not.toHaveBeenCalled();
    h.controller.setReach("chosen");
    expect(h.calls.redraw).toHaveBeenCalledTimes(1);
  });

  it("ticks and unticks a module with its tools and accounts, and ignores what it was not shown", () => {
    const h = harness();
    h.controller.openForm();
    h.controller.toggleTool("docs", "search");
    expect(h.state.tokens.draft.modules).toEqual({});
    h.controller.toggleModule("docs");
    h.controller.toggleTool("docs", "search");
    h.controller.toggleAccount("docs", "work");
    expect(h.state.tokens.draft.modules["docs"]).toEqual({ tools: ["search"], accounts: ["work"] });
    h.controller.toggleModule("docs");
    expect(h.state.tokens.draft.modules).toEqual({});
  });

  it("keeps the old expiry when handed a value it does not offer", () => {
    const h = harness();
    h.controller.setExpiry("7");
    expect(h.state.tokens.draft.expiry).toBe("90");
    h.controller.setExpiry("never");
    expect(h.state.tokens.draft.expiry).toBe("never");
  });
});

describe("creating", () => {
  it("sends nothing while the form is not valid, and says what to fix", async () => {
    const h = harness();
    h.controller.openForm();
    await h.controller.submit();
    expect(h.calls.create).not.toHaveBeenCalled();
    expect(h.state.tokens.formError).toBe("errName");
    h.controller.setName("x");
    await h.controller.submit();
    expect(h.state.tokens.formError).toBe("errReach");
  });

  it("sends the request with the session token, holds the secret and closes the form", async () => {
    const h = harness();
    fill(h);
    await h.controller.submit();
    expect(h.calls.create).toHaveBeenCalledWith({ name: "new", scope: { modules: "*", writes: false }, expiresInDays: 90 }, "csrf");
    expect(h.state.tokens.created).toEqual({ name: "new", secret: "pontix_SECRET" });
    expect(h.state.tokens.formOpen).toBe(false);
    expect(h.state.tokens.draft.name).toBe("");
    expect(h.calls.focus).toHaveBeenCalledWith("secret");
    // The list is read again so the new token is on it.
    expect(h.calls.load).toHaveBeenCalledTimes(1);
  });

  it("sends once when pressed twice", async () => {
    const h = harness();
    fill(h);
    await Promise.all([h.controller.submit(), h.controller.submit()]);
    expect(h.calls.create).toHaveBeenCalledTimes(1);
  });

  it("keeps the form, says why, and holds no secret when it is refused", async () => {
    for (const [error, key] of [["tokens_busy", "errBusy"], ["tokens_unreadable", "errUnreadable"], ["unknown_tool", "errGone"], ["500", "errGeneric"], ["unreachable", "errUnknown"]] as const) {
      const h = harness({ create: () => Promise.resolve({ ok: false, error }) });
      fill(h);
      await h.controller.submit();
      expect(h.state.tokens.formError, error).toBe(key);
      expect(h.state.tokens.formOpen).toBe(true);
      expect(h.state.tokens.created).toBeNull();
      expect(h.state.tokens.creating).toBe(false);
    }
    expect(createErrorKey("bad_name")).toBe("errName");
  });

  it("forgets the secret on Done, and the focus goes back to the button", async () => {
    const h = harness();
    fill(h);
    await h.controller.submit();
    h.controller.copySecret();
    expect(h.calls.copy).toHaveBeenCalledWith("pontix_SECRET");
    h.controller.done();
    expect(h.state.tokens.created).toBeNull();
    expect(JSON.stringify(h.state)).not.toContain("pontix_SECRET");
    expect(h.calls.focus).toHaveBeenLastCalledWith("create");
    h.controller.copySecret();
    expect(h.calls.copy).toHaveBeenCalledTimes(1);
  });

  it("copies the example, which has a variable and not the secret", async () => {
    const h = harness();
    h.controller.copyExample();
    expect(h.calls.copy).toHaveBeenCalledWith('curl -H "Authorization: Bearer $PONTIX_API_TOKEN" https://pontix.example/api/v1/tools');
  });
});

describe("revoking", () => {
  it("asks first, naming the token, and sends nothing until confirmed", () => {
    const h = harness();
    h.controller.askRevoke("ab12");
    expect(h.state.tokens.dialog).toEqual({ id: "ab12", name: "home" });
    expect(h.calls.revoke).not.toHaveBeenCalled();
    h.controller.closeDialog();
    expect(h.state.tokens.dialog).toBeNull();
    expect(h.calls.revoke).not.toHaveBeenCalled();
  });

  it("ignores a token that is not on the list", () => {
    const h = harness();
    h.controller.askRevoke("nope");
    expect(h.state.tokens.dialog).toBeNull();
  });

  it("revokes on confirm, closes the question first, and reads the list again", async () => {
    const h = harness();
    h.controller.askRevoke("ab12");
    const pending = h.controller.confirmRevoke();
    expect(h.state.tokens.dialog).toBeNull();
    await pending;
    expect(h.calls.revoke).toHaveBeenCalledWith("ab12", "csrf");
    expect(h.calls.toast).toHaveBeenCalledWith(STRINGS.en.tokens.revoked);
    expect(h.calls.load).toHaveBeenCalled();
  });

  it("says so when it was already gone, and says why when it could not be done", async () => {
    for (const [error, expected] of [["no_such_token", null], ["tokens_busy", "errBusy"], ["tokens_unreadable", "errUnreadable"], ["500", "revokeFailed"]] as const) {
      const h = harness({ revoke: () => Promise.resolve({ ok: false, error }) });
      h.controller.askRevoke("ab12");
      await h.controller.confirmRevoke();
      expect(h.state.tokens.listError, error).toBe(expected);
      if (expected === null) expect(h.calls.toast).toHaveBeenCalledWith(STRINGS.en.tokens.revokeGone);
    }
  });
});

describe("reading the list", () => {
  it("drops an answer that was superseded, so a revoked token does not come back", async () => {
    let release: (value: TokensAnswer) => void = () => undefined;
    const slow = new Promise<TokensAnswer>((resolve) => (release = resolve));
    const load = vi.fn<TokensDeps["load"]>().mockReturnValueOnce(slow).mockResolvedValueOnce(answer([]));
    const h = harness({ load });
    const first = h.controller.refresh();
    await h.controller.refresh();
    release(answer([ROW]));
    await first;
    expect(h.state.tokens.answer?.tokens).toEqual([]);
  });

  it("says it failed, and keeps what it had", async () => {
    const h = harness({ load: () => Promise.resolve(null) });
    await h.controller.refresh();
    expect(h.state.tokens.failed).toBe(true);
    expect(h.state.tokens.answer?.tokens).toHaveLength(1);
  });
});

describe("when the answer to a create never came", () => {
  it("does not claim it was not made: says it is unknown, reads the list and keeps the form", async () => {
    const h = harness({ create: () => Promise.resolve({ ok: false, error: "unreachable" }) });
    fill(h);
    await h.controller.submit();
    expect(h.state.tokens.formError).toBe("errUnknown");
    expect(h.state.tokens.formOpen).toBe(true);
    expect(h.state.tokens.draft.name).toBe("  new  ");
    expect(h.calls.load).toHaveBeenCalledTimes(1);
  });
});

describe("the form while a create is on its way", () => {
  it("cannot be cancelled or edited, so its outcome is about what was sent", async () => {
    let answer = (_: { ok: false; error: string }): void => undefined;
    const h = harness({ create: () => new Promise((resolve) => (answer = resolve)) });
    fill(h);
    const sent = JSON.stringify(h.state.tokens.draft);
    const pending = h.controller.submit();
    h.controller.cancelForm();
    h.controller.setName("another");
    h.controller.setWrites(true);
    answer({ ok: false, error: "unreachable" });
    await pending;

    expect(h.state.tokens.formOpen).toBe(true);
    expect(h.state.tokens.formError).toBe("errUnknown");
    expect(JSON.stringify(h.state.tokens.draft)).toBe(sent);
    h.controller.cancelForm();
    expect(h.state.tokens.formOpen).toBe(false);
  });
});

describe("the list after a change that went through", () => {
  it("drops a revoked row at once, even when reading the list again fails", async () => {
    const h = harness({ load: () => Promise.resolve(null) });
    h.controller.askRevoke("ab12");
    await h.controller.confirmRevoke();
    expect(h.state.tokens.answer?.tokens).toEqual([]);
    expect(h.state.tokens.failed).toBe(true);
  });

  it("adds a created token at once, even when reading the list again fails", async () => {
    const h = harness({ load: () => Promise.resolve(null) });
    fill(h);
    await h.controller.submit();
    expect(h.state.tokens.answer?.tokens.map((token) => token.name)).toEqual(["home", "new"]);
  });

  it("retries a read that failed", async () => {
    const h = harness({ load: () => Promise.resolve(null) });
    await h.controller.refresh();
    expect(h.state.tokens.failed).toBe(true);
    const ok = harness();
    ok.state.tokens.failed = true;
    await ok.controller.refresh();
    expect(ok.state.tokens.failed).toBe(false);
  });
});

describe("where the focus goes on an error", () => {
  it("is the field that is wrong, in every case", async () => {
    const h = harness();
    h.controller.openForm();
    await h.controller.submit();
    expect(h.calls.focus).toHaveBeenLastCalledWith("name");
    h.controller.setName("x");
    await h.controller.submit();
    expect(h.calls.focus).toHaveBeenLastCalledWith("reach");
    h.controller.setReach("chosen");
    await h.controller.submit();
    expect(h.calls.focus).toHaveBeenLastCalledWith("modules");
    for (const error of ["tokens_busy", "unknown_tool", "500", "unreachable"]) {
      const g = harness({ create: () => Promise.resolve({ ok: false, error }) });
      fill(g);
      await g.controller.submit();
      expect(g.calls.focus, error).toHaveBeenLastCalledWith("error");
    }
  });
});
