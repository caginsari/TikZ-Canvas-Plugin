// Round 21 probe: ink-box measurement of imported icons in REAL Chromium.
// The canvas self-heal must rasterize a library SVG (Fortinet-style: viewBox,
// NO width/height attrs, transparent padding inside) offscreen and recover the
// ink fractions; the node's <image> must then draw the CROPPED viewBox and the
// hit box must hug the ink (carrier = letterbox × inkFrac), so edge tips land on
// the glyph. jsdom cannot do this (no Image/canvas) — hence a browser probe.
'use strict';
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const SHELL = '/home/cagin/Documents/Unsloth Studio/Projects/Joplin-Improvements-480dc1bb/sandbox/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell';
const DIST = '/home/cagin/Documents/Certifications/Joplin_TikZPlugin/dist';

// viewBox 192×192, ink rect x:12..180 y:25.44..166.56 → fractions .0625/.1325/.9375/.8675
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><rect x="12" y="25.44" width="168" height="141.12" fill="#cc0000"/></svg>';
const MODEL = { nodes: [{ id: 'r3', type: 'image', x: 4, y: 4, label: 'R3', imageId: 'atk1' }], edges: [] };
const INIT = {
  figures: [{ model: MODEL, dirty: false, active: 0, isNew: false, hadModel: true, build: 'probe21' }],
  libraries: [{ id: 'libF', name: 'Fortinet', items: [{ id: 'atk1', label: 'ATP Firewall', src: SVG }] }],
};

function buildHost() {
  const idx = fs.readFileSync(DIST + '/index.js', 'utf8');
  const i = idx.indexOf('<!DOCTYPE html>');
  const dialog = idx.slice(i, idx.indexOf('</html>', i) + 7);
  const headStart = dialog.indexOf('<head>') + 6;
  const headEnd = dialog.indexOf('</head>');
  const cssM = dialog.slice(headStart, headEnd).match(/<style>([\s\S]*?)<\/style>/);
  const css = cssM ? cssM[1].replace(/\\n/g, '\n').replace(/\\(['"\\])/g, '$1') : '';
  const inner = dialog.slice(dialog.indexOf('<body>') + 6, dialog.indexOf('</body>'))
    .replace(/<script>window\.__TIKZ_INIT__=\$\{e\};<\/script>/, '')
    .replace(/<\\\/script>/g, '</script>');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="katex.min.css">
<style>html,body{margin:0;height:100%;background:#1e1e1e}
#joplin-plugin-content,#joplin-plugin-content-root{height:100%;min-height:0;display:flex;flex-direction:column}</style>
<style>${css}</style>
</head><body>
<div id="joplin-plugin-content"><div id="joplin-plugin-content-root">${inner}</div></div>
<script>window.__errs=[];window.onerror=function(m,s,l){window.__errs.push({m:String(m),s:String(s).split('/').pop(),l:l});};
window.webviewApi={postMessage:function(m){if(m&&m.type==='tikzCanvas:getInit')return Promise.resolve(${JSON.stringify(INIT)});return Promise.resolve(null);}};</script>
<script src="katex.min.js"></script>
<script src="canvasView.js"></script>
</body></html>`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail: detail || '' }); }

async function main() {
  const host = buildHost();
  const server = http.createServer((req, res) => {
    if (req.url === '/host') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(host); return; }
    const p = DIST + req.url.split('?')[0];
    fs.readFile(p, (e, d) => { if (e) { res.writeHead(404); res.end('nf'); return; }
      res.writeHead(200, { 'Content-Type': p.endsWith('.css') ? 'text/css' : p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }); res.end(d); });
  });
  server.listen(8936, () => {
    const proc = spawn(SHELL, ['--remote-debugging-port=9226', '--no-sandbox', '--headless', '--disable-gpu', '--window-size=1280,860', 'about:blank'], { stdio: 'ignore' });
    setTimeout(async () => {
      try {
        const list = await fetch('http://127.0.0.1:9226/json/list').then((r) => r.json());
        const page = list.find((t) => t.type === 'page');
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        let id = 0; const pend = {};
        const send = (method, params) => new Promise((res) => { const i = ++id; pend[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
        ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; return; } };
        await new Promise((r) => { ws.onopen = r; });
        await send('Runtime.enable'); await send('Page.enable');
        await send('Page.navigate', { url: 'http://127.0.0.1:8936/host' });
        await sleep(2500); // async ink measurement + repaint
        const ev = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) check('no-eval-exception', false, JSON.stringify(r.exceptionDetails).slice(0, 300));
          return r.result.result && r.result.result.value !== undefined ? r.result.result.value : null;
        };
        const model = await ev(`(function(){var el=document.getElementById('canvasState');if(!el||!el.value)return null;
          var j=JSON.parse(decodeURIComponent(escape(atob(el.value))));return ((j.figures&&j.figures[j.active||0])||j).model;})()`);
        const ink = model && model.nodes[0] && model.nodes[0].imgInk;
        check('self-heal measured imgInk', !!ink, JSON.stringify(ink));
        if (ink) {
          const near = (a, b) => Math.abs(a - b) < 0.01;
          check('ink fractions match true rect', near(ink.l, 0.0625) && near(ink.t, 0.1325) && near(ink.r, 0.9375) && near(ink.b, 0.8675),
            `got l=${ink.l} t=${ink.t} r=${ink.r} b=${ink.b}`);
        }
        // drawn <image> must use the CROPPED viewBox (12 25.44 168 141.12 ± rounding)
        const href = await ev(`(function(){var g=document.querySelector('g.node[data-id="r3"] image');if(!g)return null;return g.getAttribute('href')||'';})()`);
        const vb = href ? /viewBox="([^"]+)"/.exec(decodeURIComponent(href.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''))) : null;
        // measured ink carries ±1px AA slack vs the true rect (t≈0.129-0.137):
        // accept y in [24,26.5] and h in [139,144] around the true 25.44/141.12
        const vbn = vb ? vb[1].trim().split(/\s+/).map(Number) : null;
        check('drawn svg viewBox cropped to ink', !!vbn && vbn.length === 4 && Math.abs(vbn[0] - 12) < 0.5 && vbn[1] > 24 && vbn[1] < 26.5 && Math.abs(vbn[2] - 168) < 1 && vbn[3] > 139 && vbn[3] < 144, vb ? vb[1] : 'no image/href');
        // hit box hugs ink: carrier = letterbox(24×15 by aspect 1)=15×15mm × inkFrac → 13.125×11.025mm; at PX_PER_CM=45 → px = mm/10*45
        const hb = await ev(`(function(){var g=document.querySelector('g.node[data-id="r3"] .glyph-hitbox');if(!g)return null;return {w:+g.getAttribute('width'),h:+g.getAttribute('height')};})()`);
        const expW = 13.125 / 10 * 45, expH = 11.025 / 10 * 45;
        check('hit box hugs ink carrier', !!hb && Math.abs(hb.w - expW) < 1 && Math.abs(hb.h - expH) < 1, hb ? `got ${hb.w}×${hb.h}px want ~${expW.toFixed(1)}×${expH.toFixed(1)}` : 'no hitbox');
        const errs = await ev('window.__errs||[]');
        // Only errors from the scripts under test matter; the embedded dialog
        // HTML carries inline bootstrap chunks that reference webpack `exports`
        // outside the real bundle context (harness artifact, pre-existing).
        const real = Array.isArray(errs) ? errs.filter((e) => /canvasView\.js|katex\.min\.js/.test(e.s || '')) : [{ m: 'errs-not-array' }];
        check('no page errors in canvasView/katex', real.length === 0, JSON.stringify(real).slice(0, 200) + ' | all: ' + JSON.stringify(errs).slice(0, 160));
      } catch (e) { check('probe ran', false, String(e).slice(0, 300)); }
      server.close(); proc.kill();
      let fail = 0;
      for (const r of results) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`); }
      console.log(fail === 0 ? 'PROBE21 ALL PASS' : `PROBE21 ${fail} FAILURES`);
      process.exit(fail === 0 ? 0 : 1);
    }, 1200);
  });
}
main();
