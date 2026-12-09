import type { StoredFileEntry } from "@pontix/core";
import { describe, expect, it } from "vitest";
import type { FilesAnswer, PanelModule } from "../contract.js";
import { LOCALES, type Locale } from "../i18n.js";
import { emptyState, stringsFor, type AppState } from "../state.js";
import { areaLabel, filesView, uploadTargets } from "./files.js";
import { navMarkup } from "./nav.js";

/** The Files pane, rendered from a state a test made up. */
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 9, 10, 30);
const REF_A = "0123456789abcdef0123456789abcdef";
const REF_B = "fedcba9876543210fedcba9876543210";

function module(id: string, displayName: string, accounts: readonly { name: string; primary: boolean }[]): PanelModule {
  return {
    id,
    displayName,
    homepage: "https://example.test",
    sourceKind: "official_api",
    category: "messaging",
    enabled: true,
    configured: true,
    credentials: [],
    accounts: accounts.map((account) => ({ ...account, credentials: [] })),
    tools: [],
  };
}

const TELEGRAM = module("telegram", "Telegram", [{ name: "default", primary: true }]);
const GCAL = module("gcal", "Google Calendar", [
  { name: "default", primary: true },
  { name: "work", primary: false },
]);

function entry(over: Partial<StoredFileEntry> = {}): StoredFileEntry {
  return {
    area: "telegram",
    ref: REF_A,
    kind: "stored",
    name: "photo.jpg",
    mimeType: "image/jpeg",
    size: 1536,
    createdAt: T0,
    expiresAt: T0 + 7 * DAY,
    ...over,
  };
}

function answer(files: readonly StoredFileEntry[] = []): FilesAnswer {
  return {
    dir: "/data/files",
    maxBytes: 50 * 1024 * 1024,
    maxTotalBytes: 1024 * 1024 * 1024,
    usedBytes: 3 * 1024 * 1024,
    ttlMs: 7 * DAY,
    files,
  };
}

function state(over: Partial<AppState> = {}): AppState {
  return { ...emptyState("en"), modules: [TELEGRAM, GCAL], files: answer(), ...over };
}

describe("the upload targets", () => {
  it("name the primary account by the connector alone, and any other account after an @", () => {
    expect(uploadTargets(state()).map((target) => target.area)).toEqual(["telegram", "gcal", "gcal@work"]);
  });

  it("label a lone account with the connector's name and tell several apart by account", () => {
    expect(uploadTargets(state()).map((target) => target.label)).toEqual(["Telegram", "Google Calendar · default", "Google Calendar · work"]);
  });

  it("are the connector's name where an area is known and the folder's own name where it is not", () => {
    expect(areaLabel(state(), "gcal@work")).toBe("Google Calendar · work");
    expect(areaLabel(state(), "removed-connector")).toBe("removed-connector");
  });
});

describe("the Files pane", () => {
  it.each(["en", "es"] as const)("shows an interrupted upload by its label, with delete and no download (%s)", (locale) => {
    const incomplete = entry({ kind: "upload", name: "", expiresAt: null, ref: REF_B, incomplete: true });
    const html = filesView(state({ locale, files: answer([incomplete]) }));
    const label = stringsFor(emptyState(locale)).filesIncomplete;
    expect(html).toContain(label);
    expect(html).toContain("data-file-delete");
    expect(html).toContain(`data-file-ref="${REF_B}"`);
    expect(html).not.toContain(" download>");
    expect(html).not.toContain(`href="/files/telegram/uploads/${REF_B}"`);
  });

  it("says it is loading until the answer arrives, and that it failed when it did", () => {
    expect(filesView(state({ files: null }))).toContain("Loading the files");
    const failed = filesView(state({ files: null, filesFailed: true }));
    expect(failed).toContain("could not be read");
    expect(failed).not.toContain("Loading");
  });

  it("shows the folder read-only, with why it is not changed here", () => {
    const html = filesView(state());
    expect(html).toContain("<code>/data/files</code>");
    expect(html).toContain("PONTIX_FILES_DIR");
    // Read-only: nothing on the page can submit a new directory.
    expect(html).not.toMatch(/<input[^>]*(?:data-files-dir|name="dir")/);
  });

  it("shows usage against the total, the per-file cap and the retention", () => {
    const html = filesView(state());
    expect(html).toContain("3 MiB of 1 GiB used");
    expect(html).toContain("Largest file: 50 MiB");
    expect(html).toContain("deleted after 7 days");
  });

  it("says there is nothing yet instead of drawing an empty table", () => {
    const html = filesView(state());
    expect(html).toContain("No files yet");
    expect(html).not.toContain("<table>");
  });

  it("lists a connector's file with its size, when it was added and when it goes", () => {
    const html = filesView(state({ files: answer([entry()]) }));
    expect(html).toContain("photo.jpg");
    expect(html).toContain("1.5 KiB");
    expect(html).toContain("2026-12-09 10:30");
    expect(html).toContain("2026-12-16 10:30");
    expect(html).toContain("saved by the connector");
    expect(html).toContain(`href="/files/telegram/${REF_A}"`);
  });

  it("lists an upload as one that never goes, and links to its own path", () => {
    const html = filesView(state({ files: answer([entry({ kind: "upload", name: "cv.pdf", expiresAt: null, ref: REF_B })]) }));
    expect(html).toContain("uploaded by you");
    expect(html).toContain(">never<");
    expect(html).toContain(`href="/files/telegram/uploads/${REF_B}"`);
    expect(html).toContain('data-file-kind="upload"');
  });

  it("groups files under their connector's name, one table each", () => {
    const html = filesView(state({ files: answer([entry(), entry({ area: "gcal@work", ref: REF_B, name: "x.ics" })]) }));
    expect(html.match(/<table>/g)).toHaveLength(2);
    expect(html).toContain("<h2>Telegram</h2>");
    expect(html).toContain("<h2>Google Calendar · work</h2>");
  });

  it("gives every row a delete button that carries what the handler needs and nothing it could use as a path", () => {
    const html = filesView(state({ files: answer([entry()]) }));
    expect(html).toContain(`data-file-delete data-file-area="telegram" data-file-kind="stored" data-file-ref="${REF_A}" data-file-name="photo.jpg"`);
  });

  it("escapes a file name that is trying to be markup", () => {
    const evil = `"><img src=x onerror=alert(1)>.pdf`;
    const html = filesView(state({ files: answer([entry({ name: evil })]) }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;.pdf");
    expect(html).not.toContain(`data-file-name="${evil}`);
  });

  it("escapes an area that is not a connector it knows", () => {
    const html = filesView(state({ files: answer([entry({ area: "gone" })]) }));
    expect(html).toContain("<h2>gone</h2>");
  });
});

describe("the upload form", () => {
  it("offers every connector and account, the first one chosen", () => {
    const html = filesView(state());
    expect(html).toContain('<option value="telegram" selected>Telegram</option>');
    expect(html).toContain('<option value="gcal@work">Google Calendar · work</option>');
    expect(html).toContain("data-upload-file");
    expect(html).toContain("data-upload");
  });

  it("keeps the area chosen earlier, and falls back to the first when it is gone", () => {
    expect(filesView(state({ filesArea: "gcal@work" }))).toContain('<option value="gcal@work" selected>');
    expect(filesView(state({ filesArea: "removed" }))).toContain('<option value="telegram" selected>');
  });

  it("is disabled, and says so, while an upload runs", () => {
    const html = filesView(state({ filesUploading: true }));
    expect(html).toContain("Uploading…");
    expect(html).toMatch(/<button class="quiet narrow" data-upload disabled>/);
  });

  it("explains itself instead of offering an empty list when no connector is installed", () => {
    const html = filesView(state({ modules: [] }));
    expect(html).toContain("Add a connector first");
    expect(html).not.toContain("<select");
  });
});

describe("the sidebar entry", () => {
  it("is there, with no count until the pane was read, then how many files", () => {
    expect(navMarkup(state({ files: null }))).toContain('data-go="files"');
    expect(navMarkup(state({ files: null }))).not.toMatch(/data-go="files"[^]*?<span class="badge">\d/);
    expect(navMarkup(state({ files: answer([entry(), entry({ ref: REF_B })]) }))).toMatch(/Files<\/span><span class="badge">2</);
  });
});

describe("in every language", () => {
  const pane = (locale: Locale) => filesView(state({ locale, files: answer([entry(), entry({ kind: "upload", expiresAt: null, ref: REF_B })]) }));

  it("leaves no placeholder unsubstituted", () => {
    for (const locale of LOCALES) expect(pane(locale).match(/\{[a-z]+\}/g) ?? [], locale).toEqual([]);
  });

  it("is translated, the folder explanation and the never-expires word included", () => {
    expect(pane("es")).not.toBe(pane("en"));
    expect(pane("es")).toContain("Archivo máximo: 50 MiB");
    expect(pane("es")).toContain(">nunca<");
    expect(pane("es")).toContain("PONTIX_FILES_DIR");
    expect(navMarkup(state({ locale: "es" }))).toContain("Archivos");
  });
});
