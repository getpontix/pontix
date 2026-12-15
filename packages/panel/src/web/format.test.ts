import { describe, expect, it } from "vitest";
import { STRINGS } from "./i18n.js";
import {
  ago,
  categoryLabel,
  sourceKindLabel,
  checkVerdict,
  describes,
  esc,
  layerRefusalText,
  mark,
  monogram,
  statusOf,
  summarise,
  linkParts,
} from "./format.js";
import type { PanelModule } from "./contract.js";

const t = STRINGS.en;

const MODULE: PanelModule = {
  id: "mercadona",
  displayName: "Mercadona",
  homepage: "https://tienda.mercadona.es",
  sourceKind: "private_api",
  category: "supermarket",
  enabled: true,
  configured: true,
  credentials: [],
  accounts: [{ name: "default", primary: true, credentials: [] }],
  tools: [],
};

describe("escaping text bound for markup", () => {
  it("escapes every character that could end an attribute or open a tag", () => {
    expect(esc(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("escapes a connector's own lettering, which is data from a registry file", () => {
    // catalog.json is hand-edited, so its values reach the page as content.
    expect(monogram("x", "x", { mark: '"><script>' })).toContain("&quot;&gt;&lt;script&gt;");
  });
});

describe("a connector's mark", () => {
  it("uses the artwork when the panel has been given some", () => {
    expect(mark("lupa", "Lupa", undefined, ["lupa"])).toBe(
      '<img class="tile art" src="/icons/lupa" alt="" width="32" height="32">',
    );
  });

  it("letters it when there is no artwork", () => {
    expect(mark("lupa", "Lupa", undefined, ["mercadona"])).toContain('class="tile"');
  });

  it("uses the sampled colour when one was measured off the asset", () => {
    expect(monogram("lupa", "Lupa", { tint: "#0b3b8c" })).toContain("--tint:#0b3b8c");
  });

  it("generates a hue from the id when nothing was sampled", () => {
    // Visibly a generated tint, which claims to be nobody's brand colour. The
    // rule is sampled or generated, never traced from memory.
    const generated = monogram("mercadona", "Mercadona", undefined);

    expect(generated).toMatch(/--tint:hsl\(\d+ 92% 56%\)/);
    // Same id, same hue: a tile that changed colour between renders would read
    // as a different connector.
    expect(generated).toBe(monogram("mercadona", "Mercadona", undefined));
    expect(generated).not.toBe(monogram("playtomic", "Playtomic", undefined));
  });

  it("tightens two letters, which do not otherwise fit a 2rem square", () => {
    expect(monogram("masmovil", "MasMovil", { mark: "MM" })).toContain('class="tile tight"');
    expect(monogram("masmovil", "MasMovil", { mark: "m" })).not.toContain("tight");
  });

  it("uses the two-block treatment only when a second colour was sampled", () => {
    expect(monogram("lupa", "Lupa", { tint: "#1", tint2: "#2" })).toContain("tile blocks");
    expect(monogram("lupa", "Lupa", { tint: "#1", ink: "#0" })).toContain("tile solid");
  });
});

describe("a tool's description", () => {
  it("uses the reader's language when the adapter wrote it", () => {
    expect(describes({ description: "English", descriptions: { es: "Español" } }, "es")).toBe("Español");
  });

  it("falls back to the model-facing wording rather than showing nothing", () => {
    // A sentence in the wrong language beats a blank cell, and the panel has no
    // business inventing a translation for somebody else's tool.
    expect(describes({ description: "English", descriptions: { fr: "Français" } }, "es")).toBe("English");
    expect(describes({ description: "English" }, "es")).toBe("English");
  });

  it("keeps the first sentence and nothing after it", () => {
    expect(summarise("One thing. Then another.")).toBe("One thing.");
  });

  it("keeps the whole text when there is only one sentence", () => {
    expect(summarise("No full stop here")).toBe("No full stop here");
  });

  it("truncates a first sentence too long for a table cell", () => {
    const long = `${"a".repeat(200)}. And more.`;
    const short = summarise(long);

    expect(short).toHaveLength(128);
    expect(short.endsWith("…")).toBe(true);
  });
});

describe("saying how long ago", () => {
  it("counts in the largest unit that is not yet one of the next", () => {
    expect(ago(5_000, t)).toBe("5s ago");
    expect(ago(59_000, t)).toBe("59s ago");
    expect(ago(60_000, t)).toBe("1m ago");
    expect(ago(3_599_000, t)).toBe("60m ago");
    expect(ago(3_600_000, t)).toBe("1h ago");
    expect(ago(86_400_000, t)).toBe("1d ago");
    expect(ago(3 * 86_400_000 + 5_000_000, t)).toBe("3d ago");
  });
});

describe("a connector's state", () => {
  it("separates not added from added and unusable", () => {
    // Three states, not two: a connector nobody enabled and one that is enabled
    // and missing a password need different answers from whoever is reading.
    expect(statusOf({ ...MODULE, enabled: false }, t).text).toBe(t.stateOff);
    expect(statusOf({ ...MODULE, configured: false }, t).text).toBe(t.stateNeedsCredentials);
    expect(statusOf(MODULE, t).text).toBe(t.stateEnabled);
  });

  it("lights the lamp only for the one that will actually run", () => {
    expect(statusOf(MODULE, t).cls).toBe("live");
    expect(statusOf({ ...MODULE, configured: false }, t).cls).toBe("dark");
  });
});

describe("naming a category", () => {
  it("translates the ones pontix declares", () => {
    expect(categoryLabel(STRINGS.es, "supermarket")).toBe("supermercado");
    expect(categoryLabel(STRINGS.es, "calendar")).toBe("calendario");
    expect(categoryLabel(STRINGS.en, "calendar")).toBe("calendar");
  });

  it("renders an unknown one as its slug rather than as a blank", () => {
    // A newer pontix than this panel. The slug is honest; nothing is a lost row.
    expect(categoryLabel(t, "veterinary")).toBe("veterinary");
  });
});

describe("wording a failed connection test", () => {
  it("calls a refused login refused, not missing", () => {
    // The bug this pins, and it was live: a wrong password came back as
    // `auth_required` — which is what `AuthSession` calls a rejection — and
    // the page told somebody who had just typed one that theirs was missing.
    const said = checkVerdict({ stage: "login", code: "auth_required" }, STRINGS.es);

    expect(said).toBe("el servicio rechazó estas credenciales");
    expect(said).not.toContain("falta");
  });

  it("calls an empty field empty", () => {
    // Same code, other side of the attempt: nothing was ever sent.
    expect(checkVerdict({ stage: "credentials", code: "auth_required" }, STRINGS.es)).toBe(
      "falta un campo obligatorio",
    );
  });

  it("keeps every other code as itself", () => {
    expect(checkVerdict({ stage: "login", code: "upstream_unavailable" }, t)).toBe(
      t.checkWhy.upstream_unavailable,
    );
    expect(checkVerdict({ stage: "login", code: "upstream_changed" }, t)).toBe(t.checkWhy.upstream_changed);
  });

  it("falls back rather than leaving the reason blank", () => {
    expect(checkVerdict({}, t)).toBe(t.checkWhy.other);
    expect(checkVerdict({ code: "something_new" }, t)).toBe(t.checkWhy.other);
  });
});

describe("links in a login's text", () => {
  it("splits text from http(s) addresses and leaves sentence punctuation out of them", () => {
    expect(linkParts("Get them at https://my.telegram.org/apps, then paste.")).toEqual([
      { text: "Get them at " },
      { text: "https://my.telegram.org/apps", href: "https://my.telegram.org/apps" },
      { text: ", then paste." },
    ]);
  });

  it("makes links of nothing but http and https", () => {
    for (const hostile of ["javascript:alert(1)", "data:text/html,x", "ftp://x.test", "<a href=x>"]) {
      expect(linkParts(hostile).every((part) => part.href === undefined)).toBe(true);
    }
  });

  it("keeps plain text whole", () => {
    expect(linkParts("line one\nline two")).toEqual([{ text: "line one\nline two" }]);
  });
});

describe("layerRefusalText", () => {
  it("has a sentence in every language for every code the server sends", () => {
    const codes = [
      "verifier_unavailable", "identity_mismatch", "no_provenance", "integrity_mismatch",
      "core_incompatible", "dependency_changed", "network", "install_timeout", "io", "registry", "unexpected",
      "deps_manifest_missing", "deps_manifest_invalid", "deps_not_covered", "dependency_script", "dependency_native",
    ];
    for (const strings of Object.values(STRINGS)) {
      for (const code of codes) {
        expect(layerRefusalText(strings, code)).not.toBe(strings.layerRefusals["other"]);
      }
    }
  });

  it("falls back to the caller's text, then to the generic one, for an unknown code", () => {
    expect(layerRefusalText(STRINGS.en, "weird", "server said")).toBe("server said");
    expect(layerRefusalText(STRINGS.en, "weird")).toBe(STRINGS.en.layerRefusals["other"]);
    expect(layerRefusalText(STRINGS.en, "constructor")).toBe(STRINGS.en.layerRefusals["other"]);
  });
});

describe("naming a source kind", () => {
  it("translates the ones pontix declares", () => {
    expect(sourceKindLabel(STRINGS.en, "browser_automation")).toBe("Browser automation");
    expect(sourceKindLabel(STRINGS.es, "authorized_export")).toBe("Exportación autorizada");
    expect(sourceKindLabel(STRINGS.es, "private_api")).toBe("API privada");
  });

  it("falls back to the raw value for an unknown one", () => {
    expect(sourceKindLabel(STRINGS.es, "carrier_pigeon")).toBe("carrier_pigeon");
  });
});
