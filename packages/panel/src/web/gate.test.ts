import { afterEach, describe, expect, it, vi } from "vitest";
import { loadDoor, type CredentialAnswer } from "./api.js";
import { EMPTY_VALUES, createGate, freshView, gateMarkup, mapSetupRefusal, type Door, type GateDeps, type GateValues } from "./gate.js";
import { STRINGS } from "./i18n.js";

const t = STRINGS.en;
const es = STRINGS.es;

/** A gate against fakes: what it drew, what it called, and what the "boxes" hold. */
function harness(door: Door | null, overrides: Partial<GateDeps["api"]> = {}) {
  let typed: GateValues | null = null;
  const drawn: Array<{ markup: string; focus: string | null }> = [];
  const calls = { setUp: [] as string[][], account: [] as string[][], passphrase: [] as string[], signedIn: [] as string[], retries: 0 };
  const gate = createGate({
    t: () => t,
    api: {
      door: async () => door,
      passphrase: async (value) => (calls.passphrase.push(value), value === "right passphrase" ? "tok" : null),
      account: async (u, p) => (calls.account.push([u, p]), { ok: true, token: "tok" }),
      setUp: async (c, u, p) => (calls.setUp.push([c, u, p]), { ok: true, token: "tok" }),
      ...overrides,
    },
    paint: (markup, focus) => drawn.push({ markup, focus }),
    read: () => typed,
    signedIn: async (token) => void calls.signedIn.push(token),
    retry: async () => void calls.retries++,
  });
  return {
    gate,
    drawn,
    calls,
    type: (values: Partial<GateValues>) => (typed = { ...EMPTY_VALUES, ...(typed ?? {}), ...values }),
    last: () => drawn[drawn.length - 1] as { markup: string; focus: string | null },
  };
}

const refuse = (status: number, error: string): CredentialAnswer => ({ ok: false, status, error });

describe("the markup of each door", () => {
  it("setup: explains the code and where to find it, states the minimum, and has autofill-friendly fields", () => {
    const html = gateMarkup(freshView("setup"), t);
    expect(html).toContain("Create your account");
    expect(html).toContain("<code>docker compose logs pontix</code>");
    expect(html).toContain("terminal where you started the panel");
    expect(html).toContain("changes every time Pontix restarts");
    expect(html).toContain("At least 12 characters.");
    // The code box: no autofill, no auto-capitalisation fights, no spellcheck underline.
    expect(html).toMatch(/id="gate-code"[^>]*autocomplete="off"[^>]*autocapitalize="characters"[^>]*spellcheck="false"/);
    expect(html).toMatch(/id="gate-username"[^>]*autocomplete="username"/);
    expect(html.match(/autocomplete="new-password"/g)).toHaveLength(2);
    expect(html).not.toContain("current-password");
    // Every input has a label, and the password rule is linked to its box.
    for (const id of ["gate-code", "gate-username", "gate-password", "gate-repeat"]) expect(html).toContain(`for="${id}"`);
    expect(html).toMatch(/id="gate-password"[^>]*aria-describedby="gate-password-help"/);
    expect(html).toMatch(/id="gate-code"[^>]*aria-describedby="gate-code-help"/);
    expect(html).toContain('type="submit"');
    expect(html).toContain("Create account");
  });

  it("setup: the show/hide toggle has an accessible name and flips both boxes", () => {
    const hidden = gateMarkup(freshView("setup"), t);
    // An id, because a redraw puts the keyboard focus back by id.
    expect(hidden).toContain('id="gate-reveal"');
    expect(hidden).toMatch(/data-gate-reveal[^>]*aria-pressed="false"[^>]*aria-label="Show password"/);
    expect(hidden.match(/type="password"/g)).toHaveLength(2);
    const shown = gateMarkup({ ...freshView("setup"), revealed: true }, t);
    expect(shown).toMatch(/aria-pressed="true"[^>]*aria-label="Hide password"/);
    expect(shown).not.toContain('type="password"');
  });

  it("account: a username and a password, nothing about a code", () => {
    const html = gateMarkup(freshView("account"), t);
    expect(html).toMatch(/id="gate-username"[^>]*autocomplete="username"/);
    expect(html).toMatch(/id="gate-password"[^>]*autocomplete="current-password"/);
    expect(html).not.toContain("gate-code");
    expect(html).not.toContain("gate-repeat");
    expect(html).toContain("Sign in");
  });

  it("passphrase: exactly the form it always was", () => {
    const html = gateMarkup(freshView("passphrase"), t);
    expect(html).toContain('id="pass"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain("Panel passphrase");
    expect(html).toContain("Set with PONTIX_PANEL_PASSPHRASE");
    expect(html).not.toContain("gate-username");
  });

  it("speaks Spanish when asked", () => {
    expect(gateMarkup(freshView("setup"), es)).toContain("Crea tu cuenta");
    expect(gateMarkup(freshView("setup"), es)).toContain("<code>docker compose logs pontix</code>");
    expect(gateMarkup(freshView("account"), es)).toContain("Usuario");
  });

  it("escapes what was typed and what is said", () => {
    const view = { ...freshView("account"), values: { ...EMPTY_VALUES, username: '"><img src=x onerror=alert(1)>' }, notice: "<b>hi</b>", errors: { password: "<script>x</script>" } };
    const html = gateMarkup(view, t);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("marks a wrong field invalid and links its message", () => {
    const html = gateMarkup({ ...freshView("setup"), errors: { code: "Wrong." } }, t);
    expect(html).toMatch(/id="gate-code"[^>]*aria-invalid="true"[^>]*aria-describedby="gate-code-help gate-code-err"/);
    expect(html).toContain('id="gate-code-err" role="alert"');
    expect(html).not.toMatch(/id="gate-username"[^>]*aria-invalid/);
  });

  it("disables the button and says what is happening while sending", () => {
    expect(gateMarkup({ ...freshView("setup"), busy: true }, t)).toMatch(/id="enter" disabled>Creating the account…/);
    expect(gateMarkup({ ...freshView("account"), busy: true }, t)).toMatch(/id="enter" disabled>Signing in…/);
    expect(gateMarkup({ ...freshView("passphrase"), busy: true }, t)).toContain("disabled");
  });
});

describe("choosing the screen", () => {
  afterEach(() => vi.unstubAllGlobals());

  const session = (body: unknown, ok = true) => vi.stubGlobal("fetch", async () => ({ ok, json: async () => body }));

  it("follows the server's door, focusing its first field", async () => {
    for (const [door, first] of [["setup", "gate-code"], ["account", "gate-username"], ["passphrase", "pass"]] as const) {
      const h = harness(door);
      await h.gate.show();
      expect(h.gate.view().door).toBe(door);
      expect(h.last().focus).toBe(first);
    }
  });

  it("treats a server with no door as the passphrase form", async () => {
    session({ signedIn: false });
    expect(await loadDoor()).toBe("passphrase");
    session({ signedIn: false, door: "open" });
    expect(await loadDoor()).toBe("passphrase");
    session({ signedIn: false, door: "setup" });
    expect(await loadDoor()).toBe("setup");
    session({ signedIn: false, door: "account" });
    expect(await loadDoor()).toBe("account");
  });

  it("says null, not passphrase, when the server could not be asked, and the gate says so without guessing a form", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await loadDoor()).toBeNull();
    session({}, false);
    expect(await loadDoor()).toBeNull();
    const h = harness(null);
    await h.gate.show();
    expect(h.gate.view().door).toBe("unknown");
    expect(h.last().markup).toContain("Pontix did not answer");
  });
});

describe("setting up", () => {
  it("sends the code, name and password, then behaves like a sign-in and leaves nothing typed behind", async () => {
    const h = harness("setup");
    await h.gate.show();
    h.type({ code: "ABCD-EFGH", username: "Ana", password: "correct horse battery", repeat: "correct horse battery" });
    await h.gate.submit();
    expect(h.calls.setUp).toEqual([["ABCD-EFGH", "Ana", "correct horse battery"]]);
    expect(h.calls.signedIn).toEqual(["tok"]);
    // The DOM written last holds neither the password nor the code.
    const html = h.last().markup;
    expect(html).not.toContain("correct horse battery");
    expect(html).not.toContain("ABCD-EFGH");
    expect(h.gate.view().values).toEqual(EMPTY_VALUES);
    // And a later sign-out finds the account screen, not the setup one.
    expect(h.gate.view().door).toBe("account");
  });

  it("does not send when the two passwords differ, and puts the focus on the second box", async () => {
    const h = harness("setup");
    await h.gate.show();
    h.type({ code: "ABCD", username: "Ana", password: "correct horse battery", repeat: "correct horse batter" });
    await h.gate.submit();
    expect(h.calls.setUp).toEqual([]);
    expect(h.last().focus).toBe("gate-repeat");
    expect(h.last().markup).toContain("do not match");
    // What was typed is kept.
    expect(h.last().markup).toContain('value="Ana"');
  });

  it("does not send without a code", async () => {
    const h = harness("setup");
    await h.gate.show();
    h.type({ username: "Ana", password: "x", repeat: "x" });
    await h.gate.submit();
    expect(h.calls.setUp).toEqual([]);
    expect(h.last().focus).toBe("gate-code");
  });

  it("maps every refusal to the box it belongs to", () => {
    const cases: Array<[string, string, string]> = [
      ["wrong_setup_code", "code", "new one every time it restarts"],
      ["username_empty", "username", "Enter a username"],
      ["username_too_long", "username", "64 characters"],
      ["username_invalid_characters", "username", "not allowed"],
      ["password_too_short", "password", "at least 12 characters"],
      ["password_too_long", "password", "1,024"],
    ];
    for (const [code, field, words] of cases) {
      const mapped = mapSetupRefusal(code, t);
      expect(mapped.kind, code).toBe("field");
      if (mapped.kind === "field") {
        expect(mapped.field, code).toBe(field);
        expect(mapped.message, code).toContain(words);
      }
    }
  });

  it("shows a refusal beside its box, keeps the typing and focuses the box", async () => {
    const h = harness("setup", { setUp: async () => refuse(401, "wrong_setup_code") });
    await h.gate.show();
    h.type({ code: "ZZZZ", username: "Ana", password: "correct horse battery", repeat: "correct horse battery" });
    await h.gate.submit();
    expect(h.last().focus).toBe("gate-code");
    expect(h.last().markup).toMatch(/id="gate-code"[^>]*aria-invalid="true"/);
    expect(h.last().markup).toContain('value="ZZZZ"');
    expect(h.last().markup).toContain('value="correct horse battery"');
    expect(h.calls.signedIn).toEqual([]);
    // Not stuck: the button is usable again.
    expect(h.last().markup).not.toContain("disabled");
  });

  it("focuses the username for a bad username and the password for a short one", async () => {
    for (const [code, focus] of [["username_empty", "gate-username"], ["password_too_short", "gate-password"]] as const) {
      const h = harness("setup", { setUp: async () => refuse(400, code) });
      await h.gate.show();
      h.type({ code: "A", username: "Ana", password: "p", repeat: "p" });
      await h.gate.submit();
      expect(h.last().focus).toBe(focus);
    }
  });

  it("switches to the sign-in screen with a message when the panel already has an account", async () => {
    // The screen asked first says setup; by the time the setup call is refused, the server says account.
    const answers: Door[] = ["setup", "account"];
    const h = harness("setup", { setUp: async () => refuse(409, "already_set_up"), door: async () => answers.shift() ?? "account" });
    await h.gate.show();
    h.type({ code: "A", username: "Ana", password: "correct horse battery", repeat: "correct horse battery" });
    await h.gate.submit();
    expect(h.gate.view().door).toBe("account");
    expect(h.last().markup).toContain("already has an account");
    expect(h.last().markup).not.toContain("gate-code");
    expect(h.last().focus).toBe("gate-username");
    // Nothing typed carries over to the new screen.
    expect(h.last().markup).not.toContain("correct horse battery");
  });

  it("says the server did not answer when the request throws, and lets the person try again", async () => {
    const h = harness("setup", {
      setUp: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await h.gate.show();
    h.type({ code: "A", username: "Ana", password: "correct horse battery", repeat: "correct horse battery" });
    await h.gate.submit();
    expect(h.last().markup).toContain("Pontix did not answer");
    expect(h.last().markup).toContain('value="Ana"');
    expect(h.last().markup).not.toContain("disabled");
  });

  it("has a generic message for anything it does not know, including a status with no code", async () => {
    for (const answer of [refuse(500, "internal_error"), refuse(502, "unknown"), refuse(403, "host_not_allowed")]) {
      const h = harness("setup", { setUp: async () => answer });
      await h.gate.show();
      h.type({ code: "A", username: "Ana", password: "correct horse battery", repeat: "correct horse battery" });
      await h.gate.submit();
      expect(h.last().markup).toContain("Something went wrong");
    }
  });

  it("sends once however many times it is submitted while it waits", async () => {
    let release: (answer: CredentialAnswer) => void = () => undefined;
    let sent = 0;
    const h = harness("setup", { setUp: () => ((sent += 1), new Promise<CredentialAnswer>((resolve) => (release = resolve))) });
    await h.gate.show();
    h.type({ code: "A", username: "Ana", password: "correct horse battery", repeat: "correct horse battery" });
    const first = h.gate.submit();
    await h.gate.submit();
    await h.gate.submit();
    expect(h.last().markup).toMatch(/id="enter" disabled/);
    release({ ok: true, token: "tok" });
    await first;
    expect(sent).toBe(1);
  });

  it("keeps what was typed when the password is shown or hidden", async () => {
    const h = harness("setup");
    await h.gate.show();
    h.type({ code: "A", username: "Ana", password: "secret-secret-1", repeat: "secret-secret-1" });
    h.gate.toggleReveal();
    expect(h.last().markup).toMatch(/type="text"[^>]*value="secret-secret-1"/);
    h.gate.toggleReveal();
    expect(h.last().markup).toMatch(/type="password"[^>]*value="secret-secret-1"/);
  });
});

describe("signing in with an account", () => {
  it("sends the username and password and signs in", async () => {
    const h = harness("account");
    await h.gate.show();
    h.type({ username: "Ana", password: "correct horse battery" });
    await h.gate.submit();
    expect(h.calls.account).toEqual([["Ana", "correct horse battery"]]);
    expect(h.calls.signedIn).toEqual(["tok"]);
    expect(h.last().markup).not.toContain("correct horse battery");
  });

  it("answers a refusal with one message beside the password, and focuses it", async () => {
    const h = harness("account", { account: async () => refuse(401, "wrong_credentials") });
    await h.gate.show();
    h.type({ username: "Ana", password: "nope-nope-nope" });
    await h.gate.submit();
    expect(h.last().markup).toContain("That username or password is not right.");
    expect(h.last().focus).toBe("gate-password");
    expect(h.last().markup).toContain('value="Ana"');
  });

  it("says the server did not answer on a network failure", async () => {
    const h = harness("account", {
      account: async () => {
        throw new TypeError("x");
      },
    });
    await h.gate.show();
    h.type({ username: "Ana", password: "nope-nope-nope" });
    await h.gate.submit();
    expect(h.last().markup).toContain("Pontix did not answer");
  });
});

describe("the passphrase gate", () => {
  it("signs in as it always did, and says when the passphrase is wrong", async () => {
    const h = harness("passphrase");
    await h.gate.show();
    h.type({ password: "wrong" });
    await h.gate.submit();
    expect(h.last().markup).toContain("That passphrase was not accepted.");
    expect(h.last().focus).toBe("pass");
    h.type({ password: "right passphrase" });
    await h.gate.submit();
    expect(h.calls.passphrase).toEqual(["wrong", "right passphrase"]);
    expect(h.calls.signedIn).toEqual(["tok"]);
    expect(h.last().markup).not.toContain("right passphrase");
  });
});

describe("which door it is", () => {
  it("shows no guessed form when the server could not be asked, and retries from the start", async () => {
    const h = harness(null);
    await h.gate.show();
    expect(h.last().markup).toContain("Pontix is not answering");
    expect(h.last().markup).not.toContain("<input");
    expect(h.last().focus).toBe("enter");
    await h.gate.submit();
    expect(h.calls.retries).toBe(1);
    expect(h.calls.passphrase).toEqual([]);
    expect(h.last().markup).toMatch(/<button[^>]*disabled/);
    h.gate.unreachable();
    expect(h.last().markup).not.toMatch(/<button[^>]*disabled/);
  });

  it("leaves no form to type into or submit while the server is being asked", async () => {
    let answer: (door: Door) => void = () => undefined;
    const h = harness(null, { door: () => new Promise((resolve) => (answer = resolve)) });
    const shown = h.gate.show();
    expect(h.last().markup).toBe("");
    answer("setup");
    await shown;
    expect(h.last()).toMatchObject({ focus: "gate-code" });
  });
});
