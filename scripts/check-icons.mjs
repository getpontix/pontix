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
// Usage: node scripts/check-icons.mjs [adapters/<id> ...]   (default: all)
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isFetchableIconUrl, sniff } from "../packages/panel/dist/icon-fetch.js";
import { MAX_ICON_BYTES } from "../packages/panel/dist/icons.js";

const TIMEOUT_MS = 10_000;
const dirs = process.argv.slice(2).length > 0
  ? process.argv.slice(2)
  : readdirSync("adapters").map((name) => join("adapters", name)).filter((dir) => existsSync(join(dir, "package.json")));

/** One plain GET with the panel's rules: https, at most one https redirect, 200, a raster type the bytes confirm, within the size limit. */
async function check(url) {
  let target = url;
  for (let hop = 0; hop < 2; hop += 1) {
    const response = await fetch(target, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status >= 300 && response.status < 400 && hop === 0) {
      const next = new URL(response.headers.get("location") ?? "", target);
      if (next.protocol !== "https:") return `redirects to ${next.protocol} instead of https:`;
      target = next.href;
      continue;
    }
    if (response.status !== 200) return `HTTP ${response.status}${response.status === 403 ? " (bot protection? use the site's static icon host)" : ""}`;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_ICON_BYTES) return `${bytes.length} bytes, over the ${MAX_ICON_BYTES} limit`;
    const kind = sniff(bytes);
    if (kind === undefined) return `not a PNG, ICO, JPEG or WebP (got ${response.headers.get("content-type") ?? "no content type"})`;
    return null;
  }
  return "more than one redirect";
}

let failed = 0;
let browserOnly = 0;
for (const dir of dirs) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (manifest.private === true) continue;
  const icon = manifest.pontix?.icon;
  if (icon === undefined) continue;
  let problem;
  if (!isFetchableIconUrl(icon)) problem = "not a URL the panel will request (https, a named host, a raster extension)";
  else problem = await check(icon).catch((error) => `request failed: ${error.message}`);
  const origins = manifest.pontix?.browserOrigins ?? [];
  if (problem === null) console.log(`ok    ${manifest.name}  ${icon}`);
  else if (isFetchableIconUrl(icon) && origins.includes(new URL(icon).origin)) {
    browserOnly += 1;
    console.log(`WARN  ${manifest.name}  ${icon}\n      browser only: ${problem}; shows once the panel's browser has passed the site's check`);
  } else {
    failed += 1;
    console.log(`FAIL  ${manifest.name}  ${icon}\n      ${problem}`);
  }
}
if (browserOnly > 0) console.log(`\n${browserOnly} icon(s) show only through the panel's browser; prefer a static icon host when the site has one.`);
if (failed > 0) {
  console.error(`\n${failed} connector icon(s) would not show in the panel.`);
  process.exit(1);
}
