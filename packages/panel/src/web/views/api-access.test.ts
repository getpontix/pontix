import { describe, expect, it } from "vitest";
import { esc } from "../format.js";
import { LOCALES, STRINGS, type Locale } from "../i18n.js";
import { emptyState, type AppState } from "../state.js";
import { emptyDraft, type Draft, type TokensAnswer } from "../tokens-model.js";
import { connectPanel, connectView } from "./connect.js";
import { apiAccessInner, tokenDialogMarkup } from "./api-access.js";

const SECRET = "pontix_THE-ONE-TIME-SECRET_0123456789abcdefghijklmnopq";

const ANSWER: TokensAnswer = {
  state: "ok",
  baseUrl: "https://pontix.example/api/v1",
  baseUrlIsDefault: false,
  modules: [
    {
      id: "wallapop",
      name: "Wallapop",
      kind: "connector",
      tools: [{ name: "search_listings", write: false }, { name: "add_favorite", write: true }],
      accounts: [{ name: "casa", primary: true }, { name: "work", primary: false }],
    },
    { id: "docs", name: "docs", kind: "mcp-server", tools: [{ name: "search" }], accounts: [] },
  ],
  tokens: [
    { id: "t1", name: "home <b>automation</b>", createdAt: "2026-12-16T12:00:00.000Z", expiresAt: "2027-03-16T12:00:00.000Z", expired: false, scope: { modules: { wallapop: { tools: ["search_listings"], accounts: ["@primary"] } }, writes: false } },
    { id: "t2", name: "old", createdAt: "2026-01-01T12:00:00.000Z", expiresAt: "2026-02-01T12:00:00.000Z", expired: true, scope: { modules: "*", writes: true } },
    { id: "t3", name: "forever", createdAt: "2026-01-01T12:00:00.000Z", expired: false, scope: { modules: { docs: {} }, writes: false } },
  ],
  problems: [],
};

function state(over: Partial<AppState["tokens"]> = {}, locale: Locale = "en"): AppState {
  const s = emptyState(locale);
  s.section = "connect";
  s.tokens = { ...s.tokens, answer: ANSWER, ...over };
  return s;
}
const form = (draft: Partial<Draft> = {}, rest: Partial<AppState["tokens"]> = {}) =>
  state({ formOpen: true, draft: { ...emptyDraft(), ...draft }, ...rest });

describe("the list", () => {
  it("says for each token what it reaches in words, read or write, and when it was made and ends", () => {
    const html = apiAccessInner(state());
    expect(html).toContain("Reaches: Wallapop, only search_listings, only on casa");
    expect(html).toContain("Reaches: Everything");
    expect(html).toContain("Reaches: docs");
    expect(html).toContain("Read only");
    expect(html).toContain("Can change data");
    expect(html).toContain("Created Dec 16, 2026");
    expect(html).toContain("Expires Mar 16, 2027");
    expect(html).toContain("<strong>Expired Feb 1, 2026</strong>");
    expect(html).toContain("Never expires");
  });

  it("escapes a name, and puts it in the revoke button's label", () => {
    const html = apiAccessInner(state());
    expect(html).not.toContain("<b>automation");
    expect(html).toContain('aria-label="Revoke home &lt;b&gt;automation&lt;/b&gt;"');
    expect(html).toContain('data-tk-revoke="t1"');
  });

  it("says there are none, and offers to make one", () => {
    const html = apiAccessInner(state({ answer: { ...ANSWER, tokens: [] } }));
    expect(html).toContain("No API tokens yet");
    expect(html).toContain("data-tk-create");
  });

  it("shows the API address with a copy button, the proxy note and a link to the guide that opens safely", () => {
    const html = apiAccessInner(state());
    expect(html).toContain("https://pontix.example/api/v1");
    expect(html).toContain("data-tk-copy-url");
    expect(html).toContain("send /api/v1 to port 7800");
    expect(html).toMatch(/<a href="https:\/\/github\.com\/getpontix\/pontix\/blob\/main\/docs\/rest-api\.md" target="_blank" rel="noopener noreferrer">/);
    expect(html).not.toContain("pontix serve --http");
    expect(apiAccessInner(state({ answer: { ...ANSWER, baseUrlIsDefault: true } }))).toContain("pontix serve --http");
  });

  it("says when the file cannot be read, and offers no form", () => {
    const html = apiAccessInner(state({ answer: { ...ANSWER, state: "unreadable", file: "api-tokens.json", reason: "not valid JSON", tokens: [] } }));
    expect(html).toContain("api-tokens.json cannot be read");
    expect(html).not.toContain("data-tk-create");
    expect(html).not.toContain("data-tk-revoke");
  });

  it("says how many entries were not understood, and what happened to them", () => {
    const one = apiAccessInner(state({ answer: { ...ANSWER, problems: [{ path: "tokens[1]", reason: "x" }] } }));
    expect(one).toContain("One entry in the token file was not understood");
    const two = apiAccessInner(state({ answer: { ...ANSWER, problems: [{ path: "a", reason: "x" }, { path: "b", reason: "y" }] } }));
    expect(two).toContain("2 entries");
  });

  it("says loading, and says failed", () => {
    expect(apiAccessInner(state({ answer: null }))).toContain("Loading tokens");
    expect(apiAccessInner(state({ answer: null, failed: true }))).toContain('role="status"');
    expect(apiAccessInner(state({ answer: null, failed: true }))).toContain("Could not load the API tokens");
  });

  it("announces a revoke that failed", () => {
    expect(apiAccessInner(state({ listError: "revokeFailed" }))).toMatch(/role="alert">The token was not revoked/);
  });
});

describe("a list that may be out of date, and one that cannot offer a form", () => {
  it("says so, with a retry, when a refresh failed and an older answer is on screen", () => {
    const html = apiAccessInner(state({ failed: true }));
    expect(html).toContain("may be out of date");
    expect(html).toContain("data-tk-retry");
    expect(html).toContain("data-tk-revoke");
    expect(apiAccessInner(state())).not.toContain("data-tk-retry");
  });

  it("lists the tokens, says connectors cannot be listed, offers a retry and no creation", () => {
    const html = apiAccessInner(state({ answer: { ...ANSWER, modules: [], modulesUnavailable: true } }));
    expect(html).toContain("data-tk-revoke");
    expect(html).toContain("cannot be listed right now");
    expect(html).toContain("data-tk-retry");
    expect(html).not.toContain("data-tk-create");
    expect(html).not.toContain("data-tk-form");
  });

  it("keeps saying a token may have been made when the form has to be hidden", () => {
    const html = apiAccessInner(form({ name: "ci" }, { formError: "errUnknown", answer: { ...ANSWER, modules: [], modulesUnavailable: true } }));
    expect(html).not.toContain("data-tk-form");
    expect(html).toContain('id="tkError"');
    expect(html).toContain("“ci”");
  });
});

describe("the writes badge", () => {
  const row = (scope: object) => apiAccessInner(state({ answer: { ...ANSWER, tokens: [{ ...ANSWER.tokens[0]!, scope: scope as never }] } }));
  it("shows only when a chosen tool can write, or that is not known", () => {
    expect(row({ modules: { wallapop: { tools: ["add_favorite"] } }, writes: true })).toContain("Can change data");
    expect(row({ modules: "*", writes: true })).toContain("Can change data");
    expect(row({ modules: { docs: {} }, writes: true })).toContain("Can change data");
  });
  it("says writes are on but nothing chosen changes data otherwise", () => {
    const html = row({ modules: { wallapop: { tools: ["search_listings"] } }, writes: true });
    expect(html).not.toContain("Can change data");
    expect(html).toContain("none of its tools changes data");
  });
  it("is read only without writes", () => {
    expect(row({ modules: "*", writes: false })).toContain("Read only");
  });
});

describe("the form", () => {
  it("has labelled controls and nothing chosen, not even a reach", () => {
    const html = apiAccessInner(form());
    expect(html).toContain('<form class="mform" data-tk-form novalidate aria-label="New API token">');
    expect(html).toContain('<label class="k" for="tkName">Name</label>');
    expect(html).toContain('<label class="k" for="tkExpiry">Expires</label>');
    expect(html).toContain('aria-describedby="tkNameHint"');
    expect(html).not.toMatch(/data-tk-reach[^>]*checked/);
    expect(html).not.toMatch(/data-tk-writes[^>]*checked/);
    expect(html).not.toContain("data-tk-module=");
    expect(html).toContain('<option value="90" selected>');
    expect(html).toContain("You have not chosen what it can reach yet.");
  });

  it("lists connectors and servers once 'only the ones I choose' is picked, each limit only for a ticked one", () => {
    const html = apiAccessInner(form({ reach: "chosen", modules: { wallapop: { tools: ["add_favorite"], accounts: ["work"] } } }));
    expect(html).toContain('data-tk-module="wallapop" checked');
    expect(html).toContain('data-tk-module="docs"');
    expect(html).not.toMatch(/data-tk-module="docs" checked/);
    expect(html).toMatch(/data-tk-tool="wallapop" data-tk-name-of="add_favorite" checked/);
    expect(html).toContain("changes data");
    expect(html).toMatch(/data-tk-account="wallapop" data-tk-name-of="work" checked/);
    // The main account is stored as @primary, so a rename keeps it.
    expect(html).toContain('data-tk-name-of="@primary"');
    // Docs is not ticked, so its tools are not offered; and it is marked as an MCP server.
    expect(html).not.toContain('data-tk-tool="docs"');
    expect(html).toContain(">MCP server<");
    expect(html).toContain("Leave all unticked to allow every tool.");
    expect(html).toContain("It can use: Wallapop, only add_favorite, only on work.");
  });

  it("does not list modules while 'everything' is picked, and says so in the summary", () => {
    const html = apiAccessInner(form({ reach: "all" }));
    expect(html).not.toContain("data-tk-module=");
    expect(html).toContain("also the ones you add later.");
  });

  it("warns about writes at all times and about the permissions only when they are on", () => {
    expect(apiAccessInner(form())).toContain("Off unless you turn it on.");
    expect(apiAccessInner(form())).not.toContain("still applies");
    const on = apiAccessInner(form({ writes: true }));
    expect(on).toContain("still applies. This token cannot open it.");
    expect(on).toContain("It can also change data at the services");
    expect(apiAccessInner(form())).toContain("It can only read");
  });

  it("warns that a token that never expires does not stop", () => {
    expect(apiAccessInner(form({ expiry: "never" }))).toContain("works until you revoke it");
    expect(apiAccessInner(form({ expiry: "never" }))).toContain("It never expires.");
    expect(apiAccessInner(form())).not.toContain("works until you revoke it");
  });

  it("announces what it refused with, marks the name, and disables Create while it works", () => {
    const refused = apiAccessInner(form({}, { formError: "errName" }));
    expect(refused).toMatch(/role="alert">Give the token a name/);
    expect(refused).toContain('aria-invalid="true"');
    expect(apiAccessInner(form({}, { creating: true }))).toMatch(/data-tk-submit disabled>Creating…/);
  });

  it("makes the alert something the focus can land on, and names the token when its outcome is unknown", () => {
    const html = apiAccessInner(form({ name: "ci" }, { formError: "errUnknown" }));
    expect(html).toMatch(/id="tkError" tabindex="-1" class="verdict bad" role="alert"/);
    expect(html).toContain("whether the token “ci” was made");
  });

  it("keeps what was typed, escaped", () => {
    expect(apiAccessInner(form({ name: 'a"b<c' }))).toContain('value="a&quot;b&lt;c"');
  });

  it("has no Create button while the form is open", () => {
    expect(apiAccessInner(form())).not.toContain("data-tk-create");
  });
});

describe("the secret", () => {
  const created = { created: { name: "ci", secret: SECRET } };

  it("is shown once with a copy button, a safe example and an explicit Done", () => {
    const html = apiAccessInner(state(created));
    expect(html).toContain(SECRET);
    expect(html.split(SECRET)).toHaveLength(2);
    expect(html).toContain("It will not be shown again");
    expect(html).toContain("data-tk-copy-secret");
    expect(html).toContain(esc('curl -H "Authorization: Bearer $PONTIX_API_TOKEN" https://pontix.example/api/v1/tools'));
    expect(html).toContain("data-tk-done");
    // The heading can take the focus, so it is read out as it appears.
    expect(html).toContain('id="tkSecretTitle" tabindex="-1"');
  });

  it("offers no new form and no Create button until Done", () => {
    const html = apiAccessInner(state(created));
    expect(html).not.toContain("data-tk-create");
    expect(html).not.toContain("data-tk-form");
  });

  it("is nowhere once the state lets go of it", () => {
    const after = apiAccessInner(state({ created: null }));
    expect(after).not.toContain(SECRET);
    expect(after).not.toContain("tkSecretTitle");
    expect(after).toContain("data-tk-create");
  });

  it("is not in the rest of the Connect pane or in the first-run guide's step", () => {
    const withoutSecret = state({ created: null });
    expect(connectView(withoutSecret)).not.toContain(SECRET);
    expect(connectPanel(withoutSecret)).not.toContain("apiAccess");
    // The API access section is in the Connect pane only.
    expect(connectView(withoutSecret)).toContain('id="apiAccess"');
  });
});

describe("the revoke question", () => {
  it("names the token and says it stops on the next request", () => {
    const html = tokenDialogMarkup(state({ dialog: { id: "t1", name: "home <b>" } }));
    expect(html).toContain("Revoke “home &lt;b&gt;”?");
    expect(html).toContain("stops working on the next request");
    expect(html).toContain("data-dialog-confirm");
    expect(html).toContain("data-dialog-cancel");
    expect(html).toContain('id="mcpDialogTitle"');
  });

  it("is nothing while no question is open", () => {
    expect(tokenDialogMarkup(state())).toBe("");
  });
});

describe("in both languages", () => {
  it("says the same things with the words of each, using tú", () => {
    for (const locale of LOCALES) {
      const t = STRINGS[locale].tokens;
      const list = apiAccessInner(state({}, locale));
      expect(list, locale).toContain(esc(t.title));
      expect(list, locale).toContain(esc(t.accessRead));
      expect(list, locale).toContain(esc(t.neverExpires));
      const open = apiAccessInner({ ...form({ reach: "chosen", writes: true, modules: { wallapop: { tools: [], accounts: [] } } }), locale });
      expect(open, locale).toContain(esc(t.writesPermissions));
      expect(open, locale).toContain(esc(t.toolsHint));
      expect(open, locale).toContain(esc(t.summaryWrites));
      expect(apiAccessInner(state({ created: { name: "ci", secret: SECRET } }, locale)), locale).toContain(esc(t.secretOnce));
      expect(tokenDialogMarkup(state({ dialog: { id: "t1", name: "x" } }, locale)), locale).toContain(esc(t.revokeConfirm));
    }
    // Neutral Spanish: tú, never usted or voseo.
    const es = JSON.stringify(STRINGS.es.tokens);
    expect(es).not.toMatch(/\b(usted|ustedes|vos|tenés|elegí|podés|hacé|querés)\b/i);
  });
});
