// Round 16 probe: boot the REAL dialog in a faithful host wrapper and measure
// (a) the KaTeX overlay's position vs the node anchor vs the edge endpoint,
// (b) the ctrl+click multi-select flow (Sel counter + member boxes).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = '/home/cagin/Documents/Certifications/Joplin_TikZPlugin';
const DIST = path.join(ROOT, 'dist');
const PORT = 8931;

// ---- the init payload: a router + an equation + an edge between them ----
const INIT = {
  figures: [{
    model: {
      nodes: [
        { id: 'n0', type: 'router', x: 2, y: 6, label: 'R1' },
        { id: 'n1', type: 'text', x: 1.5, y: 1, label: '$$\\frac{a}{b}$$' },
      ],
      edges: [{ from: 'n0', to: 'n1', label: '', dashed: false }],
    },
    hadModel: true,
  }],
  initialTab: 0,
  isNew: false,
  build: 'probe',
  libraries: [],
};

function dialogHtml() {
  const s = fs.readFileSync(path.join(DIST, 'index.js'), 'utf8');
  const i = s.indexOf('<!DOCTYPE html>');
  const j = s.indexOf('</html>', i) + 7;
  return s.slice(i, j).replace('${e}', JSON.stringify(JSON.stringify(INIT)));
}

// The host page: Joplin's UserWebviewIndex injects the dialog HTML via
// innerHTML into #joplin-plugin-content > #joplin-plugin-content-root, and
// addScript() appends <script src> tags to the HOST page (same document).
function hostPage() {
  const html = dialogHtml();
  const headStyles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
  const bodyStart = html.indexOf('<body>') + 6;
  const bodyEnd = html.indexOf('</body>');
  const bodyContent = html.slice(bodyStart, bodyEnd);
  const bodyNoScript = bodyContent.replace(/<script>[\s\S]*?<\/script>/, '');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
html,body{margin:0;padding:0;width:100%;height:100vh;overflow:hidden;background:#191b1f;}
#joplin-plugin-content,#joplin-plugin-content-root{width:100%;height:100vh;}
${headStyles}
</style></head>
<body>
<div id="joplin-plugin-content"><div id="joplin-plugin-content-root">${bodyNoScript}</div></div>
<script>
window.webviewApi = {
  postMessage: async function (name, payload) {
    if (name === 'tikzCanvas:getInit') return ${JSON.stringify(INIT)};
    return { ok: true };
  },
};
</script>
<script src="/katex.min.js"></script>
<script src="/canvasView.js"></script>
</body></html>`;
}

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/host.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(hostPage());
    return;
  }
  const file = path.join(DIST, req.url.slice(1));
  if (fs.existsSync(file)) {
    const ext = path.extname(file);
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
    return;
  }
  res.writeHead(404); res.end('no');
});

function launchChrome() {
  const exe = '/home/cagin/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell';
  const proc = spawn(exe, [
    '--remote-debugging-port=0', '--no-sandbox', '--disable-gpu',
    '--window-size=1400,900', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    proc.stderr.on('data', (d) => { out += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(out); if (m) resolve({ proc, ws: m[1] }); });
    proc.on('error', reject);
    setTimeout(() => reject(new Error('no devtools endpoint: ' + out)), 15000);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  await new Promise((r) => server.listen(PORT, r));
  const { proc, ws } = await launchChrome();
  const sock = new WebSocket(ws);
  let id = 0;
  const pending = {};
  sock.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id) { if (pending[msg.id]) { pending[msg.id](msg); delete pending[msg.id]; } }
  };
  let sessionId = null;
  const send = (method, params) => new Promise((resolve) => {
    const mid = ++id;
    pending[mid] = resolve;
    const frame = { id: mid, method, params: params || {} };
    if (sessionId) frame.sessionId = sessionId;
    sock.send(JSON.stringify(frame));
  });
  await new Promise((r) => { sock.onopen = r; });
  const targets = await send('Target.getTargets');
  const pageTarget = targets.result.targetInfos.find((t) => t.type === 'page');
  const attached = await send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
  sessionId = attached.result.sessionId;
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) console.log('EVAL-ERR:', JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result;
  };

  await send('Page.enable');
  const nav = await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/host.html` });
  console.log('NAV:', JSON.stringify(nav.result || nav.error));
  await sleep(2500);
  const pageState = await evalJs(`({ url: location.href, ready: document.readyState, title: document.title, bodyLen: document.body ? document.body.innerHTML.length : -1 })`);
  console.log('PAGE:', JSON.stringify(pageState.result && pageState.result.value));

  const diag = await evalJs(`(() => {
    const out = {};
    out.katex = typeof window.katex !== 'undefined' && typeof window.katex.render === 'function';
    out.bootErr = window.__bootErr || null;
    out.consoleErrors = (window.__errs || []).slice(0, 6);
    const root = document.getElementById('joplin-plugin-content-root');
    out.rootChildren = root ? root.children.length : -1;
    const svg = document.getElementById('canvas');
    out.svg = !!svg;
    out.nodes = svg ? svg.querySelectorAll('g.node').length : -1;
    out.overlays = document.querySelectorAll('.math-overlay').length;
    const modelState = document.getElementById('canvasState');
    let model = null;
    try { model = JSON.parse(decodeURIComponent(escape(atob(modelState.value)))); } catch (e) { out.stateErr = String(e); }
    out.model = model ? { nodes: model.nodes.map(n => ({ id: n.id, type: n.type, x: n.x, y: n.y, label: n.label })), edges: model.edges } : null;
    const ov = document.querySelector('.math-overlay');
    if (ov) {
      const r = ov.getBoundingClientRect();
      out.ov = { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    }
    const g = svg && svg.querySelector('g.node[data-id="n1"]');
    if (g) {
      const r = g.getBoundingClientRect();
      out.g = { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    }
    const line = svg && svg.querySelector('line.edge-line');
    if (line) {
      const vp = svg.querySelector('g[transform]') || svg.firstElementChild;
      out.vpTransform = vp ? vp.getAttribute('transform') : null;
      out.line = { x1: +line.getAttribute('x1'), y1: +line.getAttribute('y1'), x2: +line.getAttribute('x2'), y2: +line.getAttribute('y2') };
      const mt = /translate\\(([-\\d.]+),([-\\d.]+)\\) scale\\(([-\\d.]+)\\)/.exec(out.vpTransform || '');
      if (mt) {
        const px = +mt[1], py = +mt[2], z = +mt[3];
        const sr = svg.getBoundingClientRect();
        out.lineScreen = {
          p1: [Math.round(line.x1.baseVal.value * z + px + sr.left), Math.round(line.y1.baseVal.value * z + py + sr.top)],
          p2: [Math.round(line.x2.baseVal.value * z + px + sr.left), Math.round(line.y2.baseVal.value * z + py + sr.top)],
        };
      }
      out.lineClass = line.getAttribute('class');
    }
    out.sel = document.getElementById('stSel') ? document.getElementById('stSel').textContent : null;
    return out;
  })()`);
  console.log('DIAG:', JSON.stringify(diag.result && diag.result.value, null, 1));

  const multi = await evalJs(`(() => {
    const out = {};
    const svg = document.getElementById('canvas');
    const eq = svg.querySelector('g.node[data-id="n1"]');
    const router = svg.querySelector('g.node[data-id="n0"]');
    function press(el, ctrl) {
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const opts = { bubbles: true, cancelable: true, button: 0, pointerId: 77, clientX: cx, clientY: cy, ctrlKey: !!ctrl };
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      svg.dispatchEvent(new PointerEvent('pointerup', opts));
    }
    press(eq, true);
    /*sync*/
    out.selAfterEq = document.getElementById('stSel').textContent;
    out.boxesAfterEq = svg.querySelectorAll('.sel-box').length;
    press(router, true);
    /*sync*/
    out.selAfterRouter = document.getElementById('stSel').textContent;
    out.boxesAfterRouter = svg.querySelectorAll('.sel-box').length;
    const eq2 = svg.querySelector('g.node[data-id="n1"]');
    const r2 = eq2.getBoundingClientRect();
    const cx = r2.left + r2.width / 2, cy = r2.top + r2.height / 2;
    const down = { bubbles: true, cancelable: true, button: 0, pointerId: 91, clientX: cx, clientY: cy };
    eq2.dispatchEvent(new PointerEvent('pointerdown', down));
    const mv = { bubbles: true, cancelable: true, pointerId: 91, clientX: cx + 90, clientY: cy };
    svg.dispatchEvent(new PointerEvent('pointermove', mv));
    svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 91 }));
    /*sync*/
    const st = document.getElementById('canvasState');
    const model = JSON.parse(decodeURIComponent(escape(atob(st.value))));
    out.modelAfterDrag = model.nodes.map(n => ({ id: n.id, x: n.x, y: n.y }));
    return out;
  })()`);
  console.log('MULTI:', JSON.stringify(multi.result && multi.result.value, null, 1));

  proc.kill();
  server.close();
  process.exit(0);
}

main().catch((e) => { console.error('PROBE FAIL:', e); process.exit(1); });
