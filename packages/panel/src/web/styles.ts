/**
 * The panel's stylesheet.
 *
 * A string, because CSS is a string wherever it lives and no checker reads it
 * either way — unlike the JavaScript that used to sit beside it. Kept out of
 * the document template so the markup is readable at a glance, and served
 * inline because one small local page is not worth a second request.
 */
export const STYLES = `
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
  .mark{display:flex;align-items:center;gap:.6rem;font-weight:700;letter-spacing:.15em;text-transform:uppercase;font-size:.9rem;color:var(--ink)}
  .mark .name span{color:var(--accent-bright)}
  .logo{width:1.9rem;height:auto;flex:none}
  .logo .arch{fill:none;stroke:var(--accent-bright);stroke-width:2.6;stroke-linecap:round}
  .logo .from{fill:var(--ink)}
  .logo .to{fill:var(--accent-bright)}
  .lamp{width:.62rem;height:.62rem;flex:none}
  .lamp.live{background:var(--live);box-shadow:0 0 0 3px var(--live-soft),0 0 10px var(--live)}
  .lamp.dark{background:var(--dark);box-shadow:0 0 0 3px var(--dark-soft)}
  .lamp.bad{background:var(--bad);box-shadow:0 0 0 3px var(--bad-soft)}
  .lamp.warn{background:var(--warn);box-shadow:0 0 0 3px var(--warn-soft)}

  /* ── Sign-in ─────────────────────────────────────────────────────────── */
  .gate{max-width:24rem;margin:4.5rem auto;padding:0 1.5rem}
  .gate .mark{margin:0 0 1.8rem}
  .gate h1{font-size:1.6rem;font-weight:600;margin:0 0 .4rem}
  .gate p{color:var(--ink-soft);font-size:.83rem;margin:0 0 1.6rem}
  label{display:block;font-family:var(--mono);font-size:.78rem;color:var(--ink-soft);margin-bottom:.35rem}
  input{width:100%;font-family:var(--mono);font-size:.95rem;padding:.6rem .7rem;background:var(--raised);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  input:focus-visible{outline:2px solid var(--accent-bright);outline-offset:1px}
  .primary{width:100%;margin-top:1.1rem;font-weight:600;font-size:.95rem;padding:.58rem 1.1rem;background:var(--accent);color:#fff;border:1px solid var(--accent);border-radius:2px;cursor:pointer}
  .primary:hover{background:var(--accent-bright);border-color:var(--accent-bright);color:#02121c}
  .quiet{background:none;color:var(--accent-bright);border:1px solid var(--hairline-strong);border-radius:2px;padding:.4rem .8rem;font-size:.8rem;cursor:pointer}
  .hint{margin-top:1.2rem;font-size:.78rem;color:var(--ink-faint)}
  .gate form>label{margin-top:1.1rem}
  .gate .hint.field{margin:0 0 .5rem;line-height:1.5}
  .gate input+.hint.field{margin:.6rem 0 0}
  .gate #gateNote{margin:1.2rem 0 0}
  .gate .gatenote{margin:0 0 1rem;padding:.55rem .7rem;border:1px solid var(--hairline-strong);background:var(--accent-soft);color:var(--ink);border-radius:2px}
  .gate .fielderr{margin:.4rem 0 0;font-size:.8rem;color:var(--bad)}
  .gate input[aria-invalid=true]{border-color:var(--bad)}
  .gate .pwrow{display:flex;gap:.4rem;align-items:stretch}
  .gate .pwrow input{flex:1;min-width:0}
  .gate .pwrow .quiet{flex:none;min-width:4.5rem;margin:0}
  .gate .primary:disabled{opacity:.6;cursor:default}
  .gate code{display:inline-block;max-width:100%;overflow-wrap:anywhere}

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
  td.when{font-family:var(--mono);color:var(--ink-soft);white-space:nowrap}
  td.env,td.tool,td.num{font-family:var(--mono)}
  /* Two columns: what the tool is, then what can be done about it. Fixed, so a long name or sentence wraps instead of pushing a column out of the panel. */
  table.tools{table-layout:fixed}
  table.tools td,table.tools th{vertical-align:top;overflow-wrap:anywhere}
  table.tools th:first-child,table.tools td.tool{width:55%;padding-right:1.2rem}
  table.tools td.tool{font-family:inherit}
  table.tools .tname{font-family:var(--mono)}
  table.tools .kind,table.tools .others{font-size:.76rem}
  table.tools .kind{color:var(--ink-faint)}
  table.tools .what{color:var(--ink-soft);cursor:help;margin-top:.25rem}
  td.access .acts{margin-top:.3rem;display:flex;flex-wrap:wrap;gap:.4rem}
  td.access .acts .quiet.narrow{margin:0}
  td.access .hint{color:var(--ink-faint);font-size:.74rem}
  p.scope{margin:.4rem 0;font-size:.8rem}
  p.scope select{font-family:var(--mono);font-size:.78rem;padding:.3rem .45rem;background:var(--ground);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px;max-width:100%}
  .quick{display:flex;flex-wrap:wrap;gap:.4rem;margin:.4rem 0 .8rem}
  .quick .quiet.narrow{margin:0}
  ul.rules{list-style:none;margin:.2rem 0 1rem;padding:0;font-size:.82rem}
  ul.rules li{display:flex;flex-wrap:wrap;align-items:center;gap:.3rem .6rem;padding:.4rem 0;border-bottom:1px solid var(--hairline)}
  ul.rules li span{overflow-wrap:anywhere;flex:1 1 14rem}
  ul.rules .quiet.narrow{margin:0}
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
  .id{font-weight:600;font-size:.95rem}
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
  .login-state{margin:.6rem 0 .4rem;font-size:.95rem}
  .login-state.set::before{content:"\\2713  "}
  details.tech{margin:.4rem 0 .8rem}
  details.tech summary{cursor:pointer;font-size:.78rem;color:var(--ink-faint)}
  details.tech table{margin-top:.5rem}
  .others{color:var(--warn)}
  .unconfirmed{font-family:var(--mono);font-size:.68rem;color:var(--warn);
               border:1px solid var(--warn);border-radius:2px;padding:.05rem .34rem;cursor:help}
  .cred{width:100%;min-width:9rem;font-family:var(--mono);font-size:.78rem;padding:.25rem .4rem;
        background:var(--ground);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  .primary.narrow{width:auto;margin-top:.8rem;font-size:.82rem;padding:.4rem .9rem}
  .primary.narrow:disabled{opacity:.5;cursor:default}
  .quiet.narrow{margin-left:.5rem;font-size:.82rem;padding:.4rem .9rem}
  .quiet.narrow:disabled{opacity:.5;cursor:default}
  .rollback-offer{margin:.5rem 0 0;font-size:.78rem}
  .textlink{color:var(--ink-faint);text-decoration:underline;cursor:pointer}
  .textlink:hover{color:var(--accent-bright)}
  .textlink[aria-disabled="true"]{opacity:.5;pointer-events:none}
  .account{border-top:1px solid var(--hairline);margin-top:1.2rem}
  .caption.acct{display:flex;align-items:center;gap:.5rem;flex-wrap:wrap}
  .caption.acct .quiet.narrow{margin:0 0 0 auto;padding:.15rem .6rem}
  .acctname{font-size:.82rem;letter-spacing:0;text-transform:none;color:var(--ink)}
  .addaccount{margin-top:1.4rem;border-top:1px solid var(--hairline);padding-top:.9rem}
  .newname{font-family:var(--mono);font-size:.78rem;padding:.35rem .5rem;width:12rem;
           background:var(--ground);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  .addaccount .quiet.narrow{margin-left:.5rem}
  .addaccount .hint{margin-top:.5rem}
  .verdict{margin-left:.6rem;font-family:var(--mono);font-size:.78rem;color:var(--ink-soft)}
  .verdict.ok{color:var(--live)}
  .verdict.bad{color:var(--bad)}
  .verdict pre{white-space:pre-wrap;word-break:break-word;margin:.4rem 0 0;max-height:14rem;overflow:auto}
  .steps{margin:.8rem 0 0;padding:.8rem 1rem;border:1px solid var(--hairline-strong);border-radius:2px;background:var(--ground)}
  .steps .say{margin:.3rem 0;font-size:.82rem;white-space:pre-wrap;word-break:break-word}
  .steps a{color:var(--accent-bright)}
  .steps .question{margin:.6rem 0}
  .steps .question.answered{opacity:.55}
  .steps .qr img{width:14rem;height:14rem;background:#fff;padding:.5rem;border-radius:2px;display:block}
  .steps .qr .hint{margin-top:.5rem}
  .steps .stepbar{margin-top:.6rem}
  .ver{font-family:var(--mono);font-size:.7rem;color:var(--ink-faint);margin-left:.4rem}
  .upd{font-family:var(--mono);font-size:.68rem;color:var(--accent-bright);background:var(--accent-soft);padding:.08rem .4rem;border-radius:2px;margin-right:.5rem}
  .update{margin:.6rem 0 0;font-size:.8rem}
  .update p{margin:.2rem 0}
  .update .sub{margin:.4rem 0 0}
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
  .csearch{margin:0 0 .9rem}
  .csearch label{display:block;font-family:var(--mono);font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-soft);margin-bottom:.35rem}
  .csearch input{min-height:2.25rem}
  .cchips{display:flex;flex-wrap:wrap;gap:.4rem;margin:0 0 1.2rem}
  .cchip{display:inline-flex;align-items:center;gap:.45rem;min-height:2.25rem;padding:.3rem .8rem;border-radius:2px;cursor:pointer;
         font-family:var(--mono);font-size:.76rem;background:transparent;color:var(--ink-soft);border:1px solid var(--hairline-strong)}
  .cchip:hover{color:var(--ink)}
  .cchip[aria-pressed="true"]{background:var(--accent-soft);color:var(--accent-bright);border-color:var(--accent-bright)}
  .cchip:focus-visible,.act:focus-visible{outline:2px solid var(--accent-bright);outline-offset:1px}
  .cchip .n,.cgroup-h .n{font-size:.68rem;color:var(--ink-soft)}
  .cgroup{margin-top:1.4rem}
  .cgroup-h{display:flex;align-items:center;gap:.5rem;margin:0 0 .7rem;font-family:var(--mono);font-size:.7rem;font-weight:400;
            letter-spacing:.08em;text-transform:uppercase;color:var(--ink-soft)}
  .cgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(18rem,1fr));gap:.75rem}
  .ctile{display:flex;flex-direction:column;gap:.6rem;padding:.85rem .9rem;background:var(--rail);border:1px solid var(--hairline);border-radius:2px}
  .ctile:hover{border-color:var(--hairline-strong)}
  .ctile-top{display:flex;align-items:center;gap:.7rem}
  .ctile-names{min-width:0;flex:1;overflow-wrap:anywhere}
  .ctile-desc{margin:0;font-size:.8rem;line-height:1.45;color:var(--ink-soft);
              display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .ctile-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem;margin-top:auto;
              padding-top:.6rem;border-top:1px solid var(--hairline)}
  .ctile .meta{font-family:var(--mono);font-size:.72rem;color:var(--ink-soft)}
  .pill.live{border-color:var(--live);color:var(--live);background:var(--live-soft)}
  .cempty{margin-top:1.4rem;padding:1.6rem 1rem;border:1px dashed var(--hairline-strong);border-radius:2px;text-align:center;
          font-family:var(--mono);font-size:.8rem;color:var(--ink-soft)}
  .cempty p{margin:.2rem 0}
  .sub.foot{margin-top:1.8rem}
  .act{font-family:var(--mono);font-size:.72rem;min-height:2.25rem;padding:.28rem .7rem;border-radius:2px;cursor:pointer;
       background:none;border:1px solid var(--hairline-strong);color:var(--ink-soft);white-space:nowrap}
  .act.add{border-color:var(--accent);color:var(--accent-bright)}
  .act.add:hover{background:var(--accent);color:#fff}
  .act.remove:hover{border-color:var(--bad);color:var(--bad)}
  .ctile .inst{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:flex-end;min-width:0}
  .ctile .inst code{overflow-wrap:anywhere}
  .ctile .inst details{flex-basis:100%}
  .ctile .inst pre{white-space:pre-wrap;word-break:break-word;margin:.4rem 0 0;max-height:14rem;overflow:auto;font-size:.74rem}
  .pill{font-family:var(--mono);font-size:.7rem;padding:.08rem .42rem;border:1px solid var(--hairline-strong);color:var(--ink-soft);border-radius:2px;white-space:nowrap}

  /* ── Connect a client ───────────────────────────────────────────────── */
  .connect{margin:0 0 1.2rem}
  .kv{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem .8rem;margin:.5rem 0}
  .kv .k,.snip .k{font-family:var(--mono);font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint);min-width:5.5rem}
  .kv code{word-break:break-all}
  .kv .quiet.narrow{margin-left:0}
  /* ── Files ───────────────────────────────────────────────────────────── */
  .files-upload{margin:0 0 1.4rem}
  .files-upload select,.files-upload input[type=file]{font-family:var(--mono);font-size:.78rem;max-width:100%;color:var(--ink-soft)}
  .origin{display:block;font-family:var(--mono);font-size:.7rem;color:var(--ink-faint);margin-top:.15rem}
  td.acts{white-space:nowrap;text-align:right}
  a.quiet{display:inline-block;text-decoration:none}
  .tabs{display:flex;flex-wrap:wrap;gap:.3rem;margin:.4rem 0 1rem}
  .tab{font-family:var(--mono);font-size:.76rem;padding:.35rem .8rem;border-radius:2px;cursor:pointer;background:none;border:1px solid var(--hairline-strong);color:var(--ink-soft)}
  .tab[aria-selected="true"]{border-color:var(--accent);color:var(--accent-bright);background:var(--accent-soft)}
  .snip{margin:0 0 1rem}
  .snip-steps{margin:0 0 1rem;padding:.8rem 1rem .8rem 1.5rem;border:1px solid var(--hairline-strong);border-radius:2px;background:var(--ground);display:grid;gap:.45rem;font-size:.88rem;color:var(--ink-soft)}
  .snip-bar{display:flex;align-items:center;justify-content:space-between;gap:.8rem;margin-bottom:.3rem}
  .snip pre{margin:0;padding:.8rem 1rem;background:var(--ground);border:1px solid var(--hairline-strong);border-radius:2px;font-family:var(--mono);font-size:.78rem;overflow-x:auto;white-space:pre-wrap;word-break:break-all}

  /* ── MCP servers ─────────────────────────────────────────────────────── */
  .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
  .mcard{margin:0 0 .9rem;padding:1rem 1.1rem;background:var(--rail);border:1px solid var(--hairline);border-radius:2px}
  .mcard.off .id,.mcard.off .mpkg{opacity:.6}
  .mcard.bad{border-color:var(--bad)}
  .mhead{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:.9rem}
  .mhead[data-mcp-toggle]{cursor:pointer}
  .mhead[data-mcp-toggle]:focus-visible{outline:2px solid var(--accent-bright);outline-offset:2px}
  .mtitle{min-width:0;overflow-wrap:anywhere}
  .mmeta{margin:.4rem 0 0;font-family:var(--mono);font-size:.74rem;color:var(--ink-soft)}
  .macts{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.8rem 0 0}
  .macts .quiet.narrow,.macts .primary.narrow{margin:0}
  .mform{margin:.8rem 0 0;padding:.9rem 1rem;border:1px solid var(--hairline-strong);border-radius:2px;background:var(--ground)}
  .mform h2{margin:0 0 .6rem;font-size:1rem}
  .mform .kv input{flex:1;min-width:12rem}
  .mform .kv select{flex:1;min-width:12rem;max-width:100%;font-family:var(--mono);font-size:.78rem;padding:.3rem .45rem;background:var(--ground);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  .mform .kv .check input{flex:none;min-width:0}
  .mform .hint.inline,.mcard .hint.inline{margin:0;font-size:.74rem}
  .mform fieldset{margin:.8rem 0;padding:.6rem .8rem;border:1px solid var(--hairline-strong);border-radius:2px}
  .mform legend{font-family:var(--mono);font-size:.72rem;color:var(--ink-faint);padding:0 .3rem}
  .envrow{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem;margin:.4rem 0}
  .envrow input,.envrow select{flex:1;min-width:8rem;font-family:var(--mono);font-size:.78rem;padding:.3rem .45rem;background:var(--ground);color:var(--ink);border:1px solid var(--hairline-strong);border-radius:2px}
  .envrow select{flex:0 0 auto}
  .envrow .quiet.narrow{margin:0}
  .envname{font-family:var(--mono)}
  .ferr{display:block;width:100%;color:var(--bad);font-family:var(--mono);font-size:.74rem}
  [aria-invalid="true"]{border-color:var(--bad)!important}
  .check{display:flex;align-items:center;gap:.5rem;font-family:var(--display);font-size:.82rem;color:var(--ink);margin:.4rem 0}
  .check input{width:auto}
  .note.warn{margin:.8rem 0 .4rem}
  .faint{color:var(--ink-faint);font-size:.78rem}
  .mtest{margin:.8rem 0 0;padding:.7rem .9rem;border:1px solid var(--hairline-strong);border-radius:2px;font-size:.82rem}
  .mtest p{margin:.2rem 0}
  .mtest .k{font-family:var(--mono);font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint)}
  .spin{display:inline-block;width:.8rem;height:.8rem;border:2px solid var(--hairline-strong);border-top-color:var(--accent-bright);border-radius:50%;animation:spin 1s linear infinite;vertical-align:-.1rem}
  @keyframes spin{to{transform:rotate(360deg)}}
  .picker{margin:1rem 0 0}
  .picker h3{margin:0 0 .2rem;font-size:.95rem}
  .picker .hint{margin:0 0 .6rem}
  .pfilter{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem 1rem;margin:0 0 .6rem}
  .pfilter input[type=search]{flex:1;min-width:12rem}
  .psummary{margin:0 0 .6rem;font-size:.85rem;color:var(--ink-soft)}
  .tgroup{border-bottom:1px solid var(--hairline)}
  .tgroup>summary{cursor:pointer;padding:.5rem 0;display:flex;gap:.7rem;align-items:baseline}
  .gname{font-family:var(--mono);font-size:.85rem}
  .gcount{color:var(--ink-soft);font-size:.8rem}
  .gacts{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .5rem}
  .gacts .quiet.narrow{margin:0}
  .tgroup .tlist{border-top:1px solid var(--hairline)}
  .tgroup .trow:last-child{border-bottom:0}
  .tlist{list-style:none;margin:0;padding:0;border-top:1px solid var(--hairline)}
  .trow{display:flex;gap:.7rem;padding:.6rem 0;border-bottom:1px solid var(--hairline)}
  .trow>input{width:auto;margin-top:.3rem;flex:none}
  .tbody{min-width:0;flex:1}
  .tbody label{display:inline;margin:0;color:var(--ink)}
  .tname{font-family:var(--mono);font-size:.85rem}
  .ttitle{color:var(--ink-soft);font-size:.8rem}
  .tdesc{margin:.25rem 0 0;font-size:.8rem;color:var(--ink-soft);white-space:pre-wrap;overflow-wrap:anywhere}
  .pill.warnpill{border-color:var(--warn);color:var(--warn)}
  .pill.badpill{border-color:var(--bad);color:var(--bad);margin-left:.3rem}
  .mchooser{margin:.8rem 0 0}
  .mchooser h2{margin:0 0 .3rem;font-size:1rem}
  .mchooser .hint{margin:0 0 .8rem}
  .mentry .tdesc{margin:.5rem 0 0}
  .madded{font-family:var(--mono);font-size:.74rem;color:var(--ink-faint);text-transform:uppercase;letter-spacing:.06em}
  .mlink{font-family:var(--mono);font-size:.74rem;color:var(--accent-bright)}
  .origin.mcp{color:var(--accent-bright)}
  #mcpDialog .dialog pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:14rem;overflow:auto;padding:.6rem .8rem;background:var(--ground);border:1px solid var(--hairline-strong);font-family:var(--mono);font-size:.76rem}
  #mcpDialog .dialog p{overflow-wrap:anywhere}
  #mcpDialog .dialog .tdesc{white-space:pre-wrap}

  /* ── API access (Connect pane) ──────────────────────────────────────── */
  .api-access{margin:2.4rem 0 0;padding-top:1.4rem;border-top:1px solid var(--hairline-strong)}
  .api-access h2{margin:0 0 .3rem;font-size:1.15rem}
  .api-access h2:focus-visible,.api-access h3:focus-visible{outline:2px solid var(--accent-bright);outline-offset:2px}
  .api-access .sub{margin-bottom:1rem;font-family:var(--display);font-size:.85rem}
  .api-access a{color:var(--accent-bright);text-decoration:underline;text-underline-offset:.15em}
  .tokens{list-style:none;margin:1rem 0 0;padding:0}
  .tkrow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.2rem .8rem;align-items:start;padding:.8rem 0;border-bottom:1px solid var(--hairline)}
  .tkrow>.quiet.narrow{grid-column:2;grid-row:1 / span 3;margin:0}
  .tkmain{display:flex;flex-wrap:wrap;gap:.2rem .6rem;align-items:baseline;overflow-wrap:anywhere}
  .tkreach,.tkmeta{font-size:.8rem;color:var(--ink-soft);overflow-wrap:anywhere}
  .tkmeta{font-family:var(--mono);font-size:.74rem;color:var(--ink-faint)}
  .tkrow.expired .tkmain strong{text-decoration:line-through}
  .tag{display:inline-block;font-family:var(--mono);font-size:.68rem;padding:.05rem .4rem;border:1px solid var(--hairline-strong);border-radius:2px;color:var(--ink-soft);overflow-wrap:anywhere}
  .tag.writes{border-color:var(--warn);color:var(--warn)}
  .tksecret{margin:1rem 0;padding:1rem 1.1rem;border:1px solid var(--accent);border-radius:2px;background:var(--rail)}
  .tksecret h3{margin:0 0 .4rem;font-size:1rem}
  .tksecret .secret{user-select:all;overflow-wrap:anywhere}
  .tksecret pre{margin:0;padding:.7rem .9rem;background:var(--ground);border:1px solid var(--hairline-strong);border-radius:2px;font-family:var(--mono);font-size:.76rem;white-space:pre-wrap;overflow-wrap:anywhere}
  .mform fieldset.limit{margin:.4rem 0 .6rem 1.6rem;min-width:0}
  .mform fieldset{min-width:0}
  .mform .kv label.k{margin:0}
  .mform .check{align-items:flex-start}
  .mform .check input{margin-top:.25rem}
  .mform .check code{overflow-wrap:anywhere}
  .tksummary{margin:.8rem 0 0;padding:.6rem .8rem;border-left:2px solid var(--accent);background:var(--rail)}
  .tksummary h4{margin:0 0 .3rem;font-size:.85rem}
  .tksummary p{margin:.2rem 0;font-size:.85rem;overflow-wrap:anywhere}
  .origin.api{color:var(--warn)}

  /* ── Pontix update ──────────────────────────────────────────────────── */
  .updatebar{position:fixed;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:.4rem .8rem;padding:.55rem 1rem;background:var(--raised);border-top:1px solid var(--accent);font-family:var(--mono);font-size:.78rem;color:var(--ink);z-index:5}
  .updatebar .quiet.narrow{margin:0;padding:.15rem .6rem}
  .modal{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:1.2rem;background:rgba(0,0,0,.6);z-index:10}
  .dialog{width:min(40rem,100%);max-height:100%;overflow-y:auto;padding:1.2rem 1.4rem;background:var(--raised);border:1px solid var(--hairline-strong);border-radius:2px}
  .dialog header{display:flex;align-items:center;justify-content:space-between;gap:1rem}
  .dialog h2{margin:0;font-size:1.05rem}
  .dialog h3{margin:1rem 0 .3rem;font-family:var(--mono);font-size:.82rem}
  .dialog h4{margin:.7rem 0 .2rem;font-size:.85rem}
  .dialog .notes p,.dialog .notes ul{margin:.3rem 0;font-size:.85rem}
  .dialog .notes ul{padding-left:1.2rem}
  .dialog a{color:var(--accent-bright);text-decoration:underline;text-underline-offset:.15em}
  .dialog a:visited{color:var(--accent-bright)}
  .dialog a:hover{color:var(--ink);text-decoration-thickness:2px}
  .dialog a:focus-visible{outline:2px solid var(--accent-bright);outline-offset:2px;border-radius:2px}
  .dialog .notes-label{margin:1rem 0 0;font-family:var(--mono);font-size:.7rem;letter-spacing:.06em;text-transform:uppercase;color:var(--ink-faint)}
  .dialog .faint{color:var(--ink-faint);font-size:.8rem}
  .dialog .snip{margin-top:1rem}

  /* ── First-run guide ─────────────────────────────────────────────────── */
  .guide{max-width:46rem;margin:0 auto;padding:1.5rem 1.5rem 4rem}
  .guide-top{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.8rem 1.2rem;margin:0 0 2rem}
  .guide-tools{display:flex;flex-wrap:wrap;align-items:center;gap:.6rem 1rem}
  .guide-tools .lang{margin:0}
  .guidebox{padding:0;min-width:0}
  .guidebox h1{font-size:1.7rem;margin:0 0 .5rem}
  .guide-what{margin:0 0 1.6rem;color:var(--ink-soft);font-size:.95rem}
  .guide-step{margin:0 0 .3rem;font-family:var(--mono);font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--accent-bright)}
  .guidebox h2{margin:0 0 .5rem;font-size:1.25rem;font-weight:600}
  .guidebox h2:focus-visible{outline:2px solid var(--accent-bright);outline-offset:4px}
  .guide-sub{margin:0 0 1.2rem;color:var(--ink-soft);font-size:.88rem}
  .guide-list{list-style:none;margin:0 0 1rem;padding:0;display:grid;gap:.75rem}
  .guide-item{display:grid;grid-template-columns:1.25rem minmax(0,1fr);gap:.35rem .8rem;align-items:start;padding:.85rem .9rem;background:var(--rail);border:1px solid var(--hairline);border-radius:2px}
  .guide-item:has(input:checked:not(:disabled)){border-color:var(--accent)}
  .guide input[type=checkbox]{width:1.25rem;height:1.25rem;margin:.1rem 0 0;padding:0;accent-color:var(--accent)}
  .guide-label{display:flex;align-items:center;gap:.7rem;margin:0;font-family:var(--display);font-size:1rem;color:var(--ink);cursor:pointer}
  .guide-name{font-weight:600}
  .guide-body{grid-column:2;min-width:0}
  .guide-desc{margin:0 0 .3rem;font-size:.86rem;color:var(--ink-soft)}
  .guide-ex{margin:0;font-size:.82rem;color:var(--ink-faint)}
  .guide-status{margin:.5rem 0 0;font-size:.82rem;color:var(--ink-soft)}
  .guide-status.ok{color:var(--live)}
  .guide-status.bad{color:var(--bad)}
  .guide-body .quiet.narrow{margin:.5rem 0 0}
  .guide-actions{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;margin:1.2rem 0 .6rem}
  .guide .primary.guide-go{width:auto;margin:0;min-height:2.5rem}
  .guide .quiet.guide-go{min-height:2.5rem;padding:.5rem 1rem;font-size:.9rem}
  .guide .primary:disabled{opacity:.5;cursor:default}
  .guide-more{margin:1.2rem 0 0;font-size:.85rem}
  .guide-more .hint{margin:0}
  button.textlink{background:none;border:none;padding:0;font:inherit;color:var(--accent-bright);text-decoration:underline;cursor:pointer}
  button.textlink:focus-visible{outline:2px solid var(--accent-bright);outline-offset:2px}
  .guide .guide-hint{margin:.2rem 0 0}
  .guide-wait{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem .7rem;margin:0 0 1rem;padding:.7rem .9rem;background:var(--accent-soft);border:1px solid var(--hairline-strong);border-radius:2px}
  .guide-wait-text{font-weight:600}
  .guide-wait-hint{margin:0;flex-basis:100%;font-size:.78rem}
  .lamp.wait{background:var(--accent-bright);box-shadow:0 0 0 3px var(--accent-soft);animation:pulse 1.6s ease-in-out infinite}
  @keyframes pulse{50%{opacity:.35}}
  .guide-example:not(:empty){margin:0 0 1rem;padding:.7rem .9rem;border:1px solid var(--live);background:var(--live-soft);border-radius:2px}
  .guide-try{margin:0 0 .3rem;font-size:.82rem;color:var(--ink-soft)}
  .guide-prompt{margin:0;font-size:1rem}
  .guide-connect{margin-top:1.4rem}
  .guide .kv code{overflow-wrap:anywhere}
  .guide .snip .hint{margin:.5rem 0 0}
  .guide .snip .hint code{word-break:break-all}
  @media (prefers-reduced-motion: reduce){.lamp.wait{animation:none}}
  @media (max-width:30rem){
    .guide{padding:1rem 1rem 3rem}
    .guide-item{grid-template-columns:1.25rem minmax(0,1fr);padding:.75rem}
    .guide-actions{flex-direction:column;align-items:stretch}
    .guide .primary.guide-go,.guide .quiet.guide-go{width:100%}
  }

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
    /* Each row becomes one block, the controls under the text. The headings stay for screen readers only. */
    table.tools,table.tools tbody,table.tools tr,table.tools td{display:block;width:auto}
    table.tools thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
    table.tools tr{padding:.6rem 0;border-bottom:1px solid var(--hairline)}
    table.tools td{border-bottom:0;padding:0 0 .3rem}
    table.tools th:first-child,table.tools td.tool{width:auto;padding-right:0}
  }
`;
