import { format, STRINGS } from "./i18n.js";

/**
 * The panel's single page, served inline.
 *
 * One file and no build step on purpose: the panel is a small local tool, and a
 * bundler here would buy nothing but a way for it to go stale.
 */
/**
 * @param sourceUrl Where the source of *this* running panel can be obtained.
 *   AGPL-3.0 section 13 requires whoever serves a modified version to offer its
 *   source to the people using it, and only the operator knows where their own
 *   version lives — so this is configuration, not a constant. With none set the
 *   footer names the licence and offers no link, rather than pointing at
 *   somebody else's code and calling it this one.
 */
export function page(sourceUrl?: string): string {
  // The string table is serialised in, not written inline: a missing
  // translation is then a TypeScript error rather than an `undefined` rendered
  // as text. `lang` is set by the script once a locale is picked.
  const dictionaries = JSON.stringify(STRINGS);
  // Injected, not transcribed: see the note on `format`.
  const formatSource = format.toString();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conduit</title>
<style>
  /* RavenSoft. Sampled from the brand banner rather than guessed: the ground is
     its near-black navy, the accent is the blue of the wordmark, and the lit
     cyan is the glow at the end of its circuit traces — which is why an enabled
     module glows and a disabled one is a dim trace. Committed to dark on
     purpose: the brand is dark and this is an operations panel, so every colour
     is painted explicitly and no light variant is implied. */
  :root {
    --ground:#03080f; --rail:#050b14; --raised:#0b1624;
    --ink:#eef2f6; --ink-soft:#9aa9bb; --ink-faint:#64748b;
    --hairline:#14202f; --hairline-strong:#1e2f44;
    --accent:#0063ca; --accent-bright:#00dbff; --accent-soft:#0a1b30;
    --live:#00dbff; --live-soft:#04283a;
    --dark:#3d5570; --dark-soft:#0d1725;
    --warn:#f0a93a; --warn-soft:#2a1e0a;
    --bad:#ff6b6b; --bad-soft:#2c1114;
    --display:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
    --mono:ui-monospace,"SF Mono",Menlo,monospace;
  }
  *,*::before,*::after{box-sizing:border-box}
  body{margin:0;background:var(--ground);color:var(--ink);font-family:var(--display);line-height:1.6}
  button{font-family:inherit}
  button:focus-visible{outline:2px solid var(--accent-bright);outline-offset:2px}
  code{font-family:var(--mono);font-size:.9em;background:var(--accent-soft);color:var(--accent-bright);padding:.06em .32em;border-radius:2px}
  .hidden{display:none!important}
  .mark{font-weight:700;letter-spacing:.15em;text-transform:uppercase;font-size:.9rem;color:var(--ink)}
  .mark span{color:var(--accent-bright)}
  .lamp{width:.62rem;height:.62rem;flex:none}
  .lamp.live{background:var(--live);box-shadow:0 0 0 3px var(--live-soft),0 0 10px var(--live)}
  .lamp.dark{background:var(--dark);box-shadow:0 0 0 3px var(--dark-soft)}
  .lamp.bad{background:var(--bad);box-shadow:0 0 0 3px var(--bad-soft)}

  /* ── Sign-in ─────────────────────────────────────────────────────────── */
  .gate{max-width:24rem;margin:4.5rem auto;padding:0 1.5rem}
  .gate .mark{display:block;margin:0 0 1.8rem}
  .gate h1{font-size:1.6rem;font-weight:600;margin:0 0 .4rem}
  .gate p{color:var(--ink-soft);font-size:.83rem;margin:0 0 1.6rem}
  label{display:block;font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin-bottom:.35rem}
  input{width:100%;font-family:var(--mono);font-size:.95rem;padding:.6rem .7rem;background:var(--raised);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  input:focus-visible{outline:2px solid var(--accent-bright);outline-offset:1px}
  .primary{width:100%;margin-top:1.1rem;font-weight:600;font-size:.95rem;padding:.58rem 1.1rem;background:var(--accent);color:#fff;border:1px solid var(--accent);border-radius:2px;cursor:pointer}
  .primary:hover{background:var(--accent-bright);border-color:var(--accent-bright);color:#02121c}
  .quiet{background:none;color:var(--accent-bright);border:1px solid var(--hairline-strong);border-radius:2px;padding:.4rem .8rem;font-size:.8rem;cursor:pointer}
  .hint{margin-top:1.2rem;font-size:.78rem;color:var(--ink-faint)}

  /* ── Shell ───────────────────────────────────────────────────────────── */
  .shell{display:grid;grid-template-columns:14rem minmax(0,1fr);min-height:100vh}
  .rail{background:var(--rail);border-right:1px solid var(--hairline);padding:1.7rem 0;display:flex;flex-direction:column;gap:1.7rem;position:sticky;top:0;height:100vh}
  .rail .mark{padding:0 1.3rem}
  nav{display:flex;flex-direction:column}
  nav button{display:grid;grid-template-columns:1.15rem 1fr auto;align-items:center;gap:.65rem;width:100%;text-align:left;background:none;border:none;border-left:2px solid transparent;color:var(--ink-soft);font-size:.88rem;padding:.6rem 1.3rem;cursor:pointer}
  nav button:hover{color:var(--ink);background:var(--accent-soft)}
  nav button[aria-current="true"]{color:var(--ink);border-left-color:var(--accent-bright);background:var(--accent-soft)}
  nav svg{width:1.05rem;height:1.05rem}
  .badge{font-family:var(--mono);font-size:.68rem;padding:.05rem .38rem;border-radius:2px;background:var(--dark-soft);color:var(--ink-faint);border:1px solid var(--hairline-strong)}
  .badge.hot{background:var(--warn-soft);color:var(--warn);border-color:var(--warn)}
  .rail footer{margin-top:auto;padding:0 1.3rem;font-size:.75rem;color:var(--ink-faint)}
  .rail footer p{margin:0 0 .8rem}
  .licence{display:flex;gap:.4rem;margin:0 0 .6rem;font-family:var(--mono);font-size:.7rem;color:var(--ink-faint)}
  .licence a{color:var(--accent-bright)}
  .lang{display:flex;align-items:center;gap:.4rem;margin:0 0 .8rem;font-family:var(--mono);font-size:.72rem}
  .lang select{flex:1;min-width:0;font-family:var(--mono);font-size:.72rem;padding:.2rem .3rem;
               background:var(--raised);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  .lang select:focus-visible{outline:2px solid var(--accent-bright);outline-offset:1px}
  main{padding:2.3rem 2.4rem 4rem;min-width:0}
  h1{font-weight:700;letter-spacing:-.015em;margin:0;font-size:1.9rem}
  .bar{display:flex;flex-wrap:wrap;align-items:baseline;gap:.8rem 1.2rem;margin-bottom:.3rem}
  .summary{margin-left:auto;font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);display:flex;align-items:center;gap:.5rem}
  .sub{color:var(--ink-faint);font-size:.78rem;font-family:var(--mono);margin:0 0 1.9rem}
  .caption{font-family:var(--mono);font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint);margin:1.6rem 0 .4rem}
  table{width:100%;border-collapse:collapse;font-size:.8rem}
  th,td{text-align:left;padding:.4rem .8rem .4rem 0;border-bottom:1px solid var(--hairline)}
  th{font-size:.72rem;color:var(--ink-faint);font-weight:600}
  td.env,td.tool,td.num{font-family:var(--mono)}
  table.tools td:first-child{width:1%;white-space:nowrap;padding-right:1.4rem}
  table.tools td:nth-child(2){width:1%;white-space:nowrap;padding-right:1.4rem;vertical-align:top}
  td.what{color:var(--ink-soft);cursor:help}
  td.num{text-align:right;color:var(--ink-soft);font-variant-numeric:tabular-nums}
  .empty{color:var(--ink-faint);font-size:.85rem;border:1px dashed var(--hairline-strong);padding:1.5rem;border-radius:2px;text-align:center}

  /* ── Modules ─────────────────────────────────────────────────────────── */
  .board{border-top:1px solid var(--hairline-strong)}
  .row{border-bottom:1px solid var(--hairline)}
  .head{display:grid;grid-template-columns:2rem minmax(0,1fr) auto auto;align-items:center;gap:.9rem;padding:1rem 0;cursor:pointer}
  .tile{display:grid;place-items:center;width:2rem;height:2rem;border-radius:5px;flex:none;
        font-family:var(--mono);font-weight:700;font-size:.92rem;
        color:var(--tint);background:var(--raised);border:1px solid var(--hairline-strong)}
  @supports (color: color-mix(in srgb, red 50%, transparent)) {
    .tile{background:color-mix(in srgb, var(--tint) 12%, transparent);
          border-color:color-mix(in srgb, var(--tint) 42%, transparent)}
  }
  .tile.solid{background:var(--tint);border-color:var(--tint);color:var(--ink-on-tint)}
  .tile.tight{font-size:.72rem;letter-spacing:-.04em}
  .tile.art{background:none;border:none;object-fit:contain;padding:1px}
  .caption.group{display:flex;align-items:center;gap:.5rem;margin-top:1.9rem;
                 color:var(--ink-soft);border-bottom:1px solid var(--hairline-strong);padding-bottom:.35rem}
  .caption.group .count{font-size:.68rem;color:var(--ink-faint);
                        border:1px solid var(--hairline-strong);border-radius:2px;padding:.02rem .32rem}
  /* Two overlapping tilted blocks, measured off the asset rather than recalled:
     the smaller block sits upper-left, the larger one lower-right and shifted
     out, and the pair leans about 10 degrees anticlockwise — the angle of the
     top edge in the original, (106,13) to (60,21). Built in CSS because the
     mark reduces to geometry and a sampled colour pair, which needs no font
     and stays crisp at any size. */
  .tile.blocks{position:relative;overflow:visible;background:none;border:none;
               color:var(--ink-on-tint);isolation:isolate}
  .tile.blocks::before,.tile.blocks::after{content:"";position:absolute;
               border-radius:4px;transform:rotate(-10deg);z-index:-1}
  .tile.blocks::before{background:var(--tint-2);left:0;top:.05rem;width:1.45rem;height:1.45rem}
  .tile.blocks::after{background:var(--tint);right:0;bottom:.05rem;width:1.5rem;height:1.5rem}
  .id{font-family:var(--mono);font-weight:600;font-size:.92rem}
  .name{color:var(--ink-faint);font-size:.79rem}
  .state{font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);display:flex;align-items:center;gap:.45rem;white-space:nowrap}
  .switch{position:relative;width:2.9rem;height:1.55rem;flex:none}
  .switch input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;width:100%}
  .switch .track{position:absolute;inset:0;background:var(--dark-soft);border:1px solid var(--hairline-strong);border-radius:1rem;transition:background .14s,border-color .14s}
  .switch .knob{position:absolute;top:.2rem;left:.2rem;width:1.05rem;height:1.05rem;background:var(--raised);border:1px solid var(--hairline-strong);border-radius:50%;transition:transform .14s,background .14s}
  .switch input:checked~.track{background:var(--live-soft);border-color:var(--live)}
  .switch input:checked~.knob{transform:translateX(1.3rem);background:var(--live);border-color:var(--live)}
  .switch input:focus-visible~.track{outline:2px solid var(--accent-bright);outline-offset:2px}
  .body{display:none;padding:0 0 1.4rem 3.4rem}
  .row.open .body{display:block}
  .row.off .tile,.row.off .id,.row.off .name{opacity:.5}
  .set{color:var(--live);font-family:var(--mono)}
  .unset{color:var(--warn);font-family:var(--mono)}
  .others{color:var(--warn)}
  .unconfirmed{font-family:var(--mono);font-size:.68rem;color:var(--warn);
               border:1px solid var(--warn);border-radius:2px;padding:.05rem .34rem;cursor:help}
  .cred{width:100%;min-width:9rem;font-family:var(--mono);font-size:.78rem;padding:.25rem .4rem;
        background:var(--ground);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  .primary.narrow{width:auto;margin-top:.8rem;font-size:.82rem;padding:.4rem .9rem}
  .primary.narrow:disabled{opacity:.5;cursor:default}
  .note{border-left:2px solid var(--warn);background:var(--warn-soft);color:var(--warn);font-family:var(--mono);font-size:.78rem;padding:.6rem .8rem;margin:.6rem 0 0}

  /* ── Activity ────────────────────────────────────────────────────────── */
  .drift{border:1px solid var(--warn);background:var(--warn-soft);padding:1.05rem 1.15rem;margin:0 0 1.8rem;border-radius:2px}
  .drift h2{font-size:1rem;margin:0 0 .35rem;color:var(--warn)}
  .drift p{margin:0 0 .85rem;font-size:.83rem;color:var(--ink-soft)}
  .drift ul{margin:0;padding-left:1.1rem;font-size:.83rem}
  .drift li{margin:.35rem 0}
  .drift .keys{display:block;font-family:var(--mono);font-size:.76rem;color:var(--warn);margin-top:.15rem}
  .ok{color:var(--live)}.bad{color:var(--bad)}.cached{color:var(--ink-faint)}

  /* ── Catalog ─────────────────────────────────────────────────────────── */
  .cat{display:grid;grid-template-columns:2rem minmax(0,1fr) auto;gap:.9rem;align-items:center;padding:.9rem 0;border-bottom:1px solid var(--hairline)}
  .act{font-family:var(--mono);font-size:.72rem;padding:.28rem .7rem;border-radius:2px;cursor:pointer;
       background:none;border:1px solid var(--hairline-strong);color:var(--ink-soft);white-space:nowrap}
  .act.add{border-color:var(--accent);color:var(--accent-bright)}
  .act.add:hover{background:var(--accent);color:#fff}
  .act.remove:hover{border-color:var(--bad);color:var(--bad)}
  .pill{font-family:var(--mono);font-size:.7rem;padding:.08rem .42rem;border:1px solid var(--hairline-strong);color:var(--ink-soft);border-radius:2px;white-space:nowrap}

  .toast{position:fixed;left:50%;bottom:1.6rem;transform:translateX(-50%);background:var(--raised);color:var(--ink);border:1px solid var(--hairline-strong);font-family:var(--mono);font-size:.78rem;padding:.6rem 1rem;border-radius:2px;opacity:0;pointer-events:none;transition:opacity .16s}
  .toast.show{opacity:1}
  @media (prefers-reduced-motion: reduce){*{transition:none!important}}
  @media (max-width:52rem){
    .shell{grid-template-columns:minmax(0,1fr)}
    .rail{position:static;height:auto;flex-direction:row;align-items:center;gap:1rem;padding:1rem 1.2rem;overflow-x:auto;border-right:none;border-bottom:1px solid var(--hairline)}
    .rail .mark{padding:0}
    nav{flex-direction:row}
    nav button{border-left:none;border-bottom:2px solid transparent;padding:.5rem .8rem;grid-template-columns:auto auto auto}
    nav button[aria-current="true"]{border-left-color:transparent;border-bottom-color:var(--accent-bright)}
    .rail footer{display:none}
    main{padding:1.6rem 1.2rem 3rem}
    .head{grid-template-columns:2rem minmax(0,1fr) auto;row-gap:.5rem}
    .state{grid-column:2/-1}
    .body{padding-left:0}
  }
</style>
</head>
<body>

<section class="gate" id="gate">
  <p class="mark">con<span>duit</span></p>
  <h1 id="signInTitle">Sign in</h1>
  <p id="signInWhy">This panel decides which connectors run, so it asks first.</p>
  <label for="pass" id="passLabel">Panel passphrase</label>
  <input id="pass" type="password" autocomplete="current-password">
  <button class="primary" id="enter">Unlock</button>
  <p class="hint" id="gateNote">Set with CONDUIT_PANEL_PASSPHRASE.</p>
</section>

<div class="shell hidden" id="shell">
  <aside class="rail">
    <p class="mark">con<span>duit</span></p>
    <nav id="nav"></nav>
    <footer>
      <p id="credsNote">Switching a module writes only which ids are enabled.</p>
      <p class="licence">
        <span id="licenceLabel">AGPL-3.0</span>${
          sourceUrl === undefined
            ? ""
            : ` · <a id="sourceLink" href="${escapeAttribute(sourceUrl)}" rel="noreferrer">source</a>`
        }
      </p>
      <label class="lang"><span id="langLabel">Language</span>
        <select id="lang"></select>
      </label>
      <button class="quiet" id="out">Sign out</button>
    </footer>
  </aside>
  <main id="view"></main>
</div>

<div class="toast" id="toast"></div>

<script>
  var STRINGS = ${dictionaries};

  /**
   * The panel speaks the browser's language when it knows it, English when it
   * does not, and whatever the reader last chose above either.
   */
  function pickLocale() {
    var stored = null;
    try { stored = window.localStorage.getItem("conduit.locale"); } catch (e) { /* private window */ }
    if (stored && STRINGS[stored]) return stored;
    var tags = (navigator.languages || [navigator.language || "en"]);
    for (var i = 0; i < tags.length; i++) {
      var base = String(tags[i]).toLowerCase().split("-")[0];
      if (STRINGS[base]) return base;
    }
    return "en";
  }

  var LANG = pickLocale();
  var t = STRINGS[LANG];

  /** The very same function this file imports. See its note in i18n.ts. */
  var fmt = ${formatSource};

  function setLocale(next) {
    if (!STRINGS[next]) return;
    LANG = next;
    t = STRINGS[next];
    try { window.localStorage.setItem("conduit.locale", next); } catch (e) { /* private window */ }
    applyLocale();
    renderNav();
    renderView();
  }

  /** Everything outside the two rendered panes. */
  function applyLocale() {
    document.documentElement.lang = LANG;
    document.title = t.title;
    document.getElementById("signInTitle").textContent = t.signIn;
    document.getElementById("signInWhy").textContent = t.signInWhy;
    document.getElementById("passLabel").textContent = t.passphrase;
    document.getElementById("enter").textContent = t.unlock;
    document.getElementById("gateNote").textContent = t.passphraseHint;
    document.getElementById("credsNote").textContent = t.credentialsNote;
    document.getElementById("out").textContent = t.signOut;
    document.getElementById("langLabel").textContent = t.language;
    document.getElementById("licenceLabel").textContent = t.licence;
    var source = document.getElementById("sourceLink");
    if (source) source.textContent = t.source;
  }

  // Nav icons only. docs/legal.md's "do not impersonate an official app" is
  // about the User-Agent header, not artwork, so it was never the reason not to
  // ship a service's mark — see monogram() for the actual reason.
  var G = {
    modules: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><rect x="3" y="4" width="18" height="5" rx="1"/><rect x="3" y="15" width="18" height="5" rx="1"/><path d="M7 9v6M17 9v6"/></svg>',
    activity: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13h3.5l2.3-6.5 3.4 12L15 13h6"/></svg>',
    catalog: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14z"/></svg>'
  };

  // Read from the panel's registry, never held here. Anything conduit can
  // discover is absent from it, so no connector has two sources of truth.
  var CATALOG = [];

  var token = null;
  var section = "modules";
  var data = { modules: [], activity: { reported:false, events:[], drift:[] }, icons: [], canStore: false };

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c];
    });
  }
  /**
   * A connector's tile: its own lettering, in its own colours.
   *
   * For MasMovil this is not an approximation of the logo — the logo IS
   * lettering: black "MM" on #ffe200, both sampled from the asset. Lupa sets
   * "lupa" in white across two tilted colour blocks, which does not survive a
   * 2rem square, so it keeps its initial in its own measured blue.
   *
   * A connector with no sampled asset gets a hue derived from its id, which is
   * visibly a generated tint and claims to be nobody's brand colour. That is the
   * whole rule: sampled or generated, never traced from memory.
   */
  /**
   * A connector's mark: its real artwork when the panel has been given some,
   * and its lettering when it has not.
   *
   * The artwork is served by this panel from a directory, never drawn here and
   * never committed to this repository — see src/icons.ts.
   */
  function mark(id, name, brand) {
    if (data.icons.indexOf(id) !== -1) {
      return '<img class="tile art" src="/icons/' + encodeURIComponent(id) +
        '" alt="" width="32" height="32">';
    }
    return monogram(id, name, brand);
  }

  function monogram(id, name, brand) {
    brand = brand || {};
    var tint = brand.tint;
    if (!tint) {
      var hash = 0;
      for (var i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 360;
      tint = "hsl(" + (186 + (hash % 60) - 30) + " 92% 56%)";
    }
    var mark = brand.mark || String(name || id).trim().charAt(0).toLowerCase();
    var style = "--tint:" + tint + (brand.ink ? ";--ink-on-tint:" + brand.ink : "") +
      (brand.tint2 ? ";--tint-2:" + brand.tint2 : "");
    var kind = brand.tint2 ? " blocks" : brand.ink ? " solid" : "";
    return '<span class="tile' + kind + (mark.length > 1 ? " tight" : "") +
      '" style="' + style + '" aria-hidden="true">' + esc(mark) + '</span>';
  }
  function toast(message) {
    var el = document.getElementById("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { el.classList.remove("show"); }, 2400);
  }
  function ago(ms) {
    var s = Math.round(ms / 1000);
    if (s < 60) return fmt(t.agoSeconds, { n: s });
    if (s < 3600) return fmt(t.agoMinutes, { n: Math.round(s / 60) });
    return fmt(t.agoHours, { n: Math.round(s / 3600) });
  }
  /**
   * What a tool does, in the reader's language when the adapter wrote it.
   *
   * Falls back to the model-facing English rather than showing nothing: a
   * sentence in the wrong language beats a blank cell, and the panel has no
   * business inventing a translation for somebody else's tool.
   */
  function describes(tool) {
    var byLocale = tool.descriptions || {};
    return byLocale[LANG] || tool.description || "";
  }

  /** An adapter's first sentence, which is what it wrote as a summary. */
  function summarise(text) {
    var whole = String(text || "");
    var stop = whole.indexOf(". ");
    var first = stop === -1 ? whole : whole.slice(0, stop + 1);
    return first.length > 130 ? first.slice(0, 127) + "…" : first;
  }

  function statusOf(m) {
    if (!m.enabled) return { text:t.stateOff, cls:"dark" };
    if (!m.configured) return { text:t.stateNeedsCredentials, cls:"dark" };
    return { text:t.stateEnabled, cls:"live" };
  }

  function renderNav() {
    var added = data.modules.filter(function (m) { return m.enabled; });
    var ready = added.filter(function (m) { return m.configured; }).length;
    var drifted = data.activity.drift.length;
    var items = [
      { id:"modules", label:t.nav.modules, icon:G.modules, badge: ready + "/" + added.length, hot:false },
      { id:"activity", label:t.nav.activity, icon:G.activity, badge: drifted > 0 ? String(drifted) : String(data.activity.events.length), hot: drifted > 0 },
      { id:"catalog", label:t.nav.catalog, icon:G.catalog,
        badge: String(data.modules.length + CATALOG.length), hot:false }
    ];
    document.getElementById("nav").innerHTML = items.map(function (i) {
      return '<button data-go="' + i.id + '" aria-current="' + (section === i.id) + '">' + i.icon +
        '<span>' + i.label + '</span>' +
        '<span class="badge' + (i.hot ? " hot" : "") + '">' + esc(i.badge) + '</span></button>';
    }).join("");
    Array.prototype.forEach.call(document.querySelectorAll("[data-go]"), function (b) {
      b.addEventListener("click", function () {
        section = b.getAttribute("data-go");
        renderNav();
        renderView();
      });
    });
  }

  function modulesView() {
    var added = data.modules.filter(function (m) { return m.enabled; });
    var ready = added.filter(function (m) { return m.configured; }).length;
    if (added.length === 0) {
      return '<div class="bar"><h1>' + esc(t.modulesTitle) + '</h1></div>' +
        '<p class="sub">' + esc(t.modulesSub) + '</p>' +
        '<p class="empty">' + esc(t.modulesEmpty) + '</p>';
    }
    return '<div class="bar"><h1>' + esc(t.modulesTitle) + '</h1>' +
      '<div class="summary"><span class="lamp ' + (ready > 0 ? "live" : "dark") + '"></span>' +
      esc(fmt(t.modulesReadyOf, { a: ready, b: added.length })) + '</div></div>' +
      '<p class="sub">' + esc(t.modulesSub) + '</p>' +
      '<div class="board">' + added.map(function (m) {
        var s = statusOf(m);
        var missing = m.credentials.filter(function (f) { return f.required && !f.set; });
        return '<article class="row' + (m.enabled ? "" : " off") + '" data-id="' + esc(m.id) + '">' +
          '<div class="head">' +
            mark(m.id, m.displayName, m.brand) +
            '<span><span class="id">' + esc(m.id) + '</span> <span class="name">' + esc(m.displayName) + ' · ' + esc(m.sourceKind) + '</span></span>' +
            '<span class="state">' +
              (m.verifiedAt
                ? ''
                : '<span class="unconfirmed" title="' + esc(t.unverifiedWhy) + '">' +
                  esc(t.unverified) + '</span> ') +
              '<span class="lamp ' + s.cls + '"></span>' + s.text + '</span>' +
            '<label class="switch" aria-label="' + esc(fmt(t.enableAria, { a: m.id })) + '"><input type="checkbox"' + (m.enabled ? " checked" : "") + '><span class="track"></span><span class="knob"></span></label>' +
          '</div>' +
          '<div class="body">' +
            (m.enabled && missing.length
              ? '<p class="note">' + esc(fmt(t.notConfigured, {
                  a: missing.map(function (f) { return f.env; }).join(", "),
                })) + '</p>'
              : "") +
            '<p class="' + (m.verifiedAt ? "sub" : "note") + '">' +
              (m.verifiedAt
                ? esc(fmt(t.verified, { a: m.verifiedAt }))
                : esc(t.unverifiedWhy)) + '</p>' +
            '<p class="caption">' + esc(t.environment) + '</p>' +
            '<table><thead><tr><th>' + esc(t.colVariable) + '</th><th>' + esc(t.colNeed) +
            '</th><th>' + esc(t.colState) + '</th>' +
            (data.canStore ? '<th></th>' : '') + '</tr></thead><tbody>' +
            m.credentials.map(function (f) {
              var where = f.storedHere ? " · " + esc(t.storedHere) : f.set ? " · " + esc(t.inEnvironment) : "";
              // A password box, never pre-filled: the panel does not read a
              // stored value back, so there is nothing to put in it and
              // nothing that could be read off the page.
              var box = data.canStore
                ? '<td><input class="cred" data-module="' + esc(m.id) + '" data-field="' + esc(f.name) +
                  '" type="' + (f.secret ? "password" : "text") + '" autocomplete="off"' +
                  ' placeholder="' + esc(f.set ? t.replaceValue : t.enterValue) + '"></td>'
                : '';
              return '<tr><td class="env">' + esc(f.env) + '</td><td>' + esc(f.required ? t.required : t.optional) +
                (f.secret ? " · " + esc(t.secret) : "") + '</td><td class="' + (f.set ? "set" : "unset") + '">' +
                esc(f.set ? t.isSet : t.notSet) + where + '</td>' + box + '</tr>';
            }).join("") + '</tbody></table>' +
            (data.canStore
              ? '<p class="hint">' + esc(t.clearToForget) + '</p>' +
                '<button class="primary narrow" data-save="' + esc(m.id) + '">' +
                esc(t.saveCredentials) + '</button>'
              : '<p class="hint">' + esc(t.noStore) + '</p>') +
            '<p class="caption">' + esc(t.tools) + '</p>' +
            '<table class="tools"><thead><tr><th>' + esc(t.colTool) + '</th><th>' +
            esc(t.colPermissions) + '</th><th>' + esc(t.colWhat) + '</th></tr></thead><tbody>' +
            m.tools.map(function (tool) {
              var others = tool.thirdPartyData && tool.thirdPartyData.length
                ? '<br><span class="others">' + esc(t.othersData) + ": " +
                  esc(tool.thirdPartyData.join(", ")) + '</span>'
                : "";
              // The adapter's first sentence. It is written for a model and is
              // the only description there is, so shortening it here beats a
              // second field that would drift out of step with it. The whole
              // text stays on hover.
              return '<tr><td class="tool">' + esc(tool.name) + '</td><td>' +
                esc(tool.readOnly ? t.readOnly : t.writes) + others + '</td>' +
                '<td class="what" title="' + esc(describes(tool)) + '">' +
                esc(summarise(describes(tool))) + '</td></tr>';
            }).join("") + '</tbody></table>' +
            // The tools are named, not implied. A note under the whole table
            // reads as if it covered every row in it, so on a connector where
            // one tool of four returns somebody else's data it is three false
            // warnings and one true one diluted by them.
            (function () {
              var marked = m.tools.filter(function (tool) { return tool.thirdPartyData && tool.thirdPartyData.length; });
              if (!marked.length) return "";
              var names = marked.map(function (tool) { return tool.name; }).join(", ");
              return '<p class="note">' + esc(fmt(t.othersDataWhy, { a: names })) + '</p>';
            })() +
          '</div></article>';
      }).join("") + '</div>';
  }

  function activityView() {
    var a = data.activity;
    var head = '<div class="bar"><h1>' + esc(t.activityTitle) + '</h1>' +
      (a.reported
        ? '<div class="summary"><span class="lamp ' + (a.drift.length ? "bad" : "live") + '"></span>' +
          esc(fmt(a.events.length === 1 ? t.callsOne : t.callsMany, { n: a.events.length })) +
          (a.ageMs != null ? " · " + esc(ago(a.ageMs)) : "") + '</div>'
        : "") +
      '</div><p class="sub">' + esc(t.activitySub) + '</p>';

    if (!a.reported) {
      return head + '<p class="empty">' + esc(t.nothingRecorded) + '</p>';
    }

    // Drift on its own, above everything: a mapper that stopped matching the
    // service is the failure this project exists to make visible, not one error
    // among many.
    var drift = a.drift.length
      ? '<div class="drift"><h2>' + esc(t.driftTitle) + '</h2>' +
        '<p>' + esc(t.driftWhy) + '</p><ul>' +
        a.drift.slice(0, 6).map(function (e) {
          // The server reports in English; only the label around it translates.
          var keys = String(e.detail || "").split("Keys received:")[1];
          return '<li><strong>' + esc(e.tool) + '</strong>' +
            (keys ? '<span class="keys">' + esc(t.driftKeys) + ": " + esc(keys.trim()) + '</span>' : "") + '</li>';
        }).join("") + '</ul></div>'
      : "";

    var table = a.events.length
      ? '<table><thead><tr><th>' + esc(t.colTool) + '</th><th>' + esc(t.colOutcome) +
        '</th><th class="num">ms</th><th>' + esc(t.colDetail) + '</th></tr></thead><tbody>' +
        a.events.map(function (e) {
          var cls = e.outcome === "ok" ? "ok" : e.outcome === "cached" ? "cached" : "bad";
          return '<tr><td class="tool">' + esc(e.tool) + '</td>' +
            '<td class="' + cls + '">' + esc(e.outcome) + (e.code ? " · " + esc(e.code) : "") + '</td>' +
            '<td class="num">' + esc(e.durationMs) + '</td>' +
            '<td>' + esc(e.outcome === "error" ? (e.detail || "") : "") + '</td></tr>';
        }).join("") + '</tbody></table>'
      : '<p class="empty">' + esc(t.noCalls) + '</p>';

    return head + drift + '<p class="caption">' + esc(t.everyCall) + '</p>' + table;
  }

  function catalogView() {
    // Every connector, installed or not, in one list. The installed ones carry
    // an action; the ones with no package yet carry only their state, because
    // an Add button for something that cannot be added would be a lie.
    var entries = data.modules.map(function (m) {
      return {
        id: m.id, name: m.displayName, category: m.category,
        state: m.enabled ? "catalogAdded" : "catalogAvailable",
        action: m.enabled ? "remove" : "add",
      };
    }).concat(CATALOG.map(function (c) {
      // Two states, and the difference matters: one is a single command away,
      // the other has no adapter at all, so it gets no action rather than a
      // button that cannot do anything.
      return {
        id: c.id, name: c.name, category: c.category, brand: c.brand,
        state: c.status === "installable" ? "statusInstallable" : "statusPlanned",
        command: c.status === "installable" ? "pnpm add " + c.package : undefined,
      };
    })).filter(function (entry, index, all) {
      // A catalogue id that has since been packaged appears once, as installed.
      return all.findIndex(function (other) { return other.id === entry.id; }) === index;
    });

    // Grouped by category rather than listed flat: this is the list that grows
    // one connector at a time, and a category is the first thing you look for
    // when deciding what is missing.
    var order = [], byCategory = {};
    entries.forEach(function (entry) {
      var key = entry.category || "other";
      if (!byCategory[key]) { byCategory[key] = []; order.push(key); }
      byCategory[key].push(entry);
    });
    order.sort();

    return '<div class="bar"><h1>' + esc(t.catalogTitle) + '</h1>' +
      '<div class="summary">' + entries.length + " · " + order.length + " " +
      esc(order.length === 1 ? t.categoryOne : t.categoryMany) + '</div>' +
      '</div><p class="sub">' + esc(t.catalogSub) + '</p>' +
      order.map(function (category) {
        return '<p class="caption group">' + esc(t.categories[category] || category) +
          '<span class="count">' + byCategory[category].length + '</span></p>' +
          byCategory[category].map(function (entry) {
            return '<div class="cat" data-id="' + esc(entry.id) + '">' +
              mark(entry.id, entry.name, entry.brand) +
              '<span><span class="id">' + esc(entry.id) + '</span> <span class="name">' +
              esc(entry.name) + '</span></span>' +
              (entry.action
                ? '<button class="act ' + entry.action + '" data-add="' +
                  (entry.action === "add" ? "1" : "0") + '">' +
                  esc(entry.action === "add" ? t.catalogAdd : t.catalogRemove) + '</button>'
                : '<span class="pill">' + esc(t[entry.state] || entry.state) +
                  (entry.command ? ' <code>' + esc(entry.command) + '</code>' : "") + '</span>') +
              '</div>';
          }).join("");
      }).join("") +
      '<p class="sub" style="margin-top:1.8rem">' + esc(t.catalogFoot) + '</p>';
  }

  function renderView() {
    var view = document.getElementById("view");
    view.innerHTML = section === "modules" ? modulesView()
      : section === "activity" ? activityView()
      : catalogView();
    Array.prototype.forEach.call(view.querySelectorAll("[data-save]"), function (button) {
      button.addEventListener("click", function () {
        saveCredentials(button.getAttribute("data-save"), button);
      });
    });

    Array.prototype.forEach.call(view.querySelectorAll(".cred"), function (box) {
      box.addEventListener("input", function () { box.dataset.touched = "1"; });
    });

    if (section === "catalog") {
      Array.prototype.forEach.call(view.querySelectorAll(".cat .act"), function (button) {
        button.addEventListener("click", function () {
          var row = button.closest(".cat");
          switchModule(row.getAttribute("data-id"), button.getAttribute("data-add") === "1");
        });
      });
      return;
    }
    if (section !== "modules") return;
    Array.prototype.forEach.call(view.querySelectorAll(".row"), function (row) {
      row.querySelector(".head").addEventListener("click", function (event) {
        if (event.target.closest(".switch")) return;
        row.classList.toggle("open");
      });
      row.querySelector(".switch input").addEventListener("change", function (event) {
        switchModule(row.getAttribute("data-id"), event.target.checked);
      });
    });
  }

  /**
   * Sends what was typed, and only that.
   *
   * Empty boxes are left out rather than sent as empty strings: an empty box
   * means "leave what is stored alone", and clearing a stored value is done by
   * saving an empty one deliberately — which is why the box for a value that
   * exists is sent when it has been touched and skipped when it has not.
   */
  function saveCredentials(id, button) {
    var values = {};
    Array.prototype.forEach.call(document.querySelectorAll('.cred[data-module="' + id + '"]'), function (box) {
      if (box.dataset.touched === "1") values[box.getAttribute("data-field")] = box.value;
    });
    if (Object.keys(values).length === 0) return;

    button.disabled = true;
    button.textContent = t.saving;
    fetch("/api/modules/" + encodeURIComponent(id) + "/credentials", {
      method: "POST",
      headers: { "content-type": "application/json", "x-conduit-token": token || "" },
      body: JSON.stringify({ values: values }),
    }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }).then(function (body) {
      data.modules = body.modules;
      renderNav();
      renderView();
      toast(t.saved);
    }).catch(function () {
      button.disabled = false;
      button.textContent = t.saveCredentials;
      toast(t.saveFailed);
    });
  }

  function switchModule(id, enabled) {
    fetch("/api/modules/" + encodeURIComponent(id) + "/enabled", {
      method: "POST",
      headers: { "content-type":"application/json", "x-conduit-token": token || "" },
      body: JSON.stringify({ enabled: enabled }),
    }).then(function (r) {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }).then(function (body) {
      data.modules = body.modules;
      if (body.canStore !== undefined) data.canStore = body.canStore === true;
      renderNav();
      renderView();
      toast(fmt(enabled ? t.switchedOn : t.switchedOff, { a: id }));
    }).catch(function () {
      toast(t.switchFailed);
      load();
    });
  }

  function load() {
    Promise.all([
      fetch("/api/catalog").then(function (r) { return r.status === 401 ? null : r.json(); }),
      fetch("/api/modules").then(function (r) { return r.status === 401 ? null : r.json(); }),
      fetch("/api/activity").then(function (r) { return r.status === 401 ? null : r.json(); }),
    ]).then(function (answers) {
      // No session: stop here. Returning a sentinel rather than just returning,
      // because a bare return still runs the next link in the chain and would
      // show the panel to someone who was refused a moment earlier.
      if (!answers[1]) return "signed-out";

      CATALOG = answers[0] ? answers[0].connectors : [];
      data.modules = answers[1].modules;
      data.canStore = answers[1].canStore === true;
      if (answers[2]) data.activity = answers[2];

      // Artwork is asked for last: the ids to ask about come from the registry
      // that has only just arrived.
      var ids = CATALOG.map(function (c) { return c.id; }).join(",");
      return fetch("/api/icons?ids=" + encodeURIComponent(ids))
        .then(function (r) { return r.status === 401 ? null : r.json(); })
        .then(function (icons) { if (icons) data.icons = icons.ids; });
    }).then(function (outcome) {
      if (outcome === "signed-out") { show("gate"); return; }
      show("shell");
      renderNav();
      renderView();
    }).catch(function () { toast(t.cannotRead); });
  }

  function show(which) {
    document.getElementById("gate").classList.toggle("hidden", which !== "gate");
    document.getElementById("shell").classList.toggle("hidden", which !== "shell");
  }

  document.getElementById("enter").addEventListener("click", function () {
    var pass = document.getElementById("pass");
    fetch("/api/login", {
      method: "POST",
      headers: { "content-type":"application/json" },
      body: JSON.stringify({ passphrase: pass.value }),
    }).then(function (r) { return r.json().then(function (b) { return { ok:r.ok, body:b }; }); })
      .then(function (result) {
        if (!result.ok) {
          document.getElementById("gateNote").textContent = t.passphraseRejected;
          return;
        }
        token = result.body.token;
        pass.value = "";
        load();
      }).catch(function () { toast(t.noAnswer); });
  });
  document.getElementById("pass").addEventListener("keydown", function (event) {
    if (event.key === "Enter") document.getElementById("enter").click();
  });
  var picker = document.getElementById("lang");
  picker.innerHTML = Object.keys(STRINGS).map(function (code) {
    return '<option value="' + code + '"' + (code === LANG ? " selected" : "") + '>' +
      esc(STRINGS[code].nativeName) + '</option>';
  }).join("");
  picker.addEventListener("change", function (event) { setLocale(event.target.value); });

  document.getElementById("out").addEventListener("click", function () {
    fetch("/api/logout", { method:"POST", headers:{ "x-conduit-token": token || "" } })
      .then(function () { token = null; show("gate"); });
  });

  applyLocale();
  load();
</script>
</body>
</html>`;
}

/**
 * Escapes a value being placed inside a double-quoted HTML attribute.
 *
 * The source URL is operator configuration rather than user input, but it is
 * still interpolated straight into markup, and a value that closes the quote
 * early would inject an attribute. Cheap to do correctly, so it is done here
 * rather than assumed elsewhere.
 */
function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}
