#!/usr/bin/env node
// Fetches every connector's `pontix.icon` the way the panel first does (a plain
// request, no browser) and fails when one would not show. A tile without its
// icon is what the owner sees first, so this runs before a connector ships.
//
// The browser fallback is not counted as a pass: it only works on a panel whose
// browser has already passed the site's bot check, so an icon behind one can be
// missing on a fresh install. Point the manifest at the host the site's own
// <link rel="icon"> uses instead (a static or asset host). Only when no such
// host exists, and the connector declares `browserOrigins` covering the icon,
// is a plain failure a warning (`browser only`) instead of an error.
//
// Needs `pnpm build` first: it uses the panel's own URL and byte checks.
// Private packages never ship and a manifest without `pontix.icon` has no tile
// icon to check, so both are skipped.
// Usage: node scripts/check-icons.mjs [adapters/<id> ...]   (default: all)
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isFetchableIconUrl, sniff } from "../packages/panel/dist/icon-fetch.js";
import { MAX_ICON_BYTES } from "../packages/panel/dist/icons.js";

const TIMEOUT_MS = 10_000;
const dirs = process.argv.slice(2).length > 0
  ? process.argv.slice(2)
  : readdirSync("adapters").map((name) => join("adapters", name)).filter((dir) => existsSync(join(dir, "package.json")));

/** A refusal of the kind bot protection gives: a 403, or a web page where the image belongs. */
const BOT_REFUSAL = Symbol("bot refusal");

/**
 * One plain GET with the panel's rules: https, at most one redirect and only to a URL the panel would request,
 * 200, a raster type the bytes confirm, within the size limit. Returns null when the icon would show, else why not.
 */
async function check(url) {
  let target = url;
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status >= 300 && response.status < 400) {
      if (hop > 0) return { reason: "more than one redirect" };
      const next = new URL(response.headers.get("location") ?? "", target);
      if (next.protocol !== "https:" || !isFetchableIconUrl(next.href)) return { reason: `redirects to ${next.href}, which the panel will not follow` };
      target = next.href;
      continue;
    }
    if (response.status === 403) return { reason: "HTTP 403", kind: BOT_REFUSAL };
    if (response.status !== 200) return { reason: `HTTP ${response.status}`, transient: response.status >= 500 };
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_ICON_BYTES) return { reason: `${declared} bytes, over the ${MAX_ICON_BYTES} limit` };
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_ICON_BYTES) return { reason: `${bytes.length} bytes, over the ${MAX_ICON_BYTES} limit` };
    if (sniff(bytes) !== undefined) return null;
    const type = response.headers.get("content-type") ?? "no content type";
    return { reason: `not a PNG, ICO, JPEG or WebP (got ${type})`, kind: type.includes("html") ? BOT_REFUSAL : undefined };
  }
}

/** The check, tried once more after a network error or a 5xx: a third-party host having a bad second is not the icon being wrong. */
async function checkWithRetry(url) {
  for (let attempt = 0; ; attempt += 1) {
    const result = await check(url).catch((error) => ({ reason: `request failed: ${error.message}`, transient: true }));
    if (result === null || !result.transient || attempt === 1) return result;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
}

let failed = 0;
let browserOnly = 0;
for (const dir of dirs) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (manifest.private === true) continue;
  const icon = manifest.pontix?.icon;
  if (icon === undefined) continue;
  const result = isFetchableIconUrl(icon)
    ? await checkWithRetry(icon)
    : { reason: "not a URL the panel will request (https, a named host, a raster extension)" };
  const origins = manifest.pontix?.browserOrigins ?? [];
  if (result === null) console.log(`ok    ${manifest.name}  ${icon}`);
  else if (result.kind === BOT_REFUSAL && origins.includes(new URL(icon).origin)) {
    // Only a bot-style refusal on an origin the connector's browser visits can be rescued by the panel's browser.
    browserOnly += 1;
    console.log(`WARN  ${manifest.name}  ${icon}\n      browser only: ${result.reason}; shows once the panel's browser has passed the site's check`);
  } else {
    failed += 1;
    const hint = result.kind === BOT_REFUSAL ? " (bot protection? use the static host the site's own <link rel=\"icon\"> names)" : "";
    console.log(`FAIL  ${manifest.name}  ${icon}\n      ${result.reason}${hint}`);
  }
}
if (browserOnly > 0) console.log(`\n${browserOnly} icon(s) show only through the panel's browser; prefer a static icon host when the site has one.`);
if (failed > 0) {
  console.error(`\n${failed} connector icon(s) would not show in the panel.`);
  process.exit(1);
}
