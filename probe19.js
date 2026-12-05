// Round 19 probe: ctrl+click multi-select through REAL browser input.
// The fake-DOM tests dispatch synthetic pointerdown directly on <g>, which
// bypasses hit-testing; this probe drives CDP Input.dispatchMouseEvent at the
// nodes' real screen positions (with the Ctrl modifier) so elementFromPoint,
// overlay stacking and modifier delivery all behave exactly like Joplin.
'use strict';
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const SHELL = '/home/cagin/Documents/Unsloth Studio/Projects/Joplin-Improvements-480dc1bb/sandbox/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell';
const DIST = '/home/cagin/Documents/Certifications/Joplin_TikZPlugin/dist';

// Three routers, well apart — mirrors the user's R1/R2/R3 layout.
const MODEL = {
  nodes: [
    { id: 'n1', type: 'router', x: 2, y: 6, label: 'R1' },
    { id: 'n2', type: 'router', x: 8, y: 6, label: 'R2' },
    { id: 'n3', type: 'router', x: 5, y: 1.5, label: 'R3' },
  ],
  edges: [],
};
const INIT = { figures: [{ model: MODEL, dirty: false }], active: 0, isNew: false, hadModel: true, build: 'probe19' };

function buildHost() {
  const idx = fs.readFileSync(DIST + '/index.js', 'utf8');
  const i = idx.indexOf('<!DOCTYPE html>');
  const dialog = idx.slice(i, idx.indexOf('</html>', i) + 7);
  const headStart = dialog.indexOf('<head>') + 6;
  const headEnd = dialog.indexOf('</head>');
  const headRaw = dialog.slice(headStart, headEnd);
  const cssM = headRaw.match(/<style>([\s\S]*?)<\/style>/);
  const css = cssM ? cssM[1].replace(/\\n/g, '\n').replace(/\\(['"\\])/g, '$1') : '';
  const inner = dialog.slice(dialog.indexOf('<body>') + 6, dialog.indexOf('</body>'))
    .replace(/<script>window\.__TIKZ_INIT__=\$\{e\};<\/script>/, '')
    .replace(/<\\\/script>/g, '</script>');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="katex.min.css">
<style>html,body{margin:0;height:100%;background:#1e1e1e}
/* Faithful Joplin host: the dialog is innerHTML'd into #joplin-plugin-content >
   #joplin-plugin-content-root. The dialog CSS bounds them by id (height:100%
   !important); here we also give them the flex-column semantics so #main's
   flex:1/min-height:0 chain constrains #canvasWrap to the viewport. */
#joplin-plugin-content,#joplin-plugin-content-root{height:100%;min-height:0;display:flex;flex-direction:column}</style>
<style>${css}</style>
</head><body>
<div id="joplin-plugin-content"><div id="joplin-plugin-content-root">${inner}</div></div>
<script>window.__traces=[];window.__errs=[];
window.onerror=function(m,s,l,c){window.__errs.push('onerror:'+m+' @'+l+':'+c);};
window.addEventListener('unhandledrejection',function(e){window.__errs.push('rejection:'+(e.reason&&e.reason.message||e.reason));});
window.webviewApi={postMessage:function(m){if(m&&m.type==='tikzCanvas:getInit')return Promise.resolve(${JSON.stringify(INIT)});if(m&&m.type==='tikzCanvas:log')window.__traces.push(m.msg);return Promise.resolve(null);}};</script>
<script src="katex.min.js"></script>
<script src="canvasView.js"></script>
</body></html>`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const host = buildHost();
  const server = http.createServer((req, res) => {
    if (req.url === '/host') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(host); return; }
    const p = DIST + req.url.split('?')[0];
    fs.readFile(p, (e, d) => {
      if (e) { res.writeHead(404); res.end('nf'); return; }
      const ct = p.endsWith('.css') ? 'text/css' : p.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': ct }); res.end(d);
    });
  });
  server.listen(8934, () => {
    const proc = spawn(SHELL, ['--remote-debugging-port=9224', '--no-sandbox', '--headless', '--disable-gpu', '--window-size=1280,860', 'about:blank'], { stdio: 'ignore' });
    const CONSOLE = [];
    setTimeout(async () => {
      try {
        const list = await fetch('http://127.0.0.1:9224/json/list').then((r) => r.json());
        const page = list.find((t) => t.type === 'page');
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        let id = 0; const pend = {};
        const send = (method, params) => new Promise((res) => { const i = ++id; pend[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; return; }
          if (d.method === 'Runtime.exceptionThrown') CONSOLE.push('EXC: ' + JSON.stringify({ text: d.params.exceptionDetails.text, desc: d.params.exceptionDetails.exception && d.params.exceptionDetails.exception.description }).slice(0, 500));
          if (d.method === 'Log.entryAdded') CONSOLE.push('LOG: ' + d.params.entry.level + ' ' + d.params.entry.text);
        };
        await new Promise((r) => { ws.onopen = r; });
        await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
        await send('Page.navigate', { url: 'http://127.0.0.1:8934/host' });
        await sleep(2600);
        const ev = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          return r.result.result && r.result.result.value !== undefined ? r.result.result.value : r.result;
        };
        // Real mouse press+release at (x,y); modifiers: 2 = Ctrl.
        const click = async (x, y, ctrl, button) => {
          const b = button || 'left';
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: b, clickCount: 1, modifiers: ctrl ? 2 : 0 });
          await sleep(40);
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: b, clickCount: 1, modifiers: ctrl ? 2 : 0 });
          await sleep(120);
        };
        const state = () => ev(`(function(){
          var sel=(document.getElementById('stSel')||{}).textContent;
          var boxes=document.querySelectorAll('.sel-box').length;
          return {sel:sel, selBoxes:boxes};
        })()`);
        const nodePos = (id) => ev(`(function(){
          var g=document.querySelector('g.node[data-id="${id}"]');
          if(!g) return null;
          var r=g.getBoundingClientRect();
          var cx=r.left+r.width/2, cy=r.top+r.height/2;
          var top=document.elementFromPoint(cx,cy);
          var tg=top?top.closest('g.node'):null;
          return {x:cx,y:cy,w:r.width,h:r.height,
                  topTag:top?top.tagName:null, topClass:top?(top.getAttribute('class')||''):null,
                  topNodeId:tg?tg.dataset.id:null};
        })()`);

        const out = {};
        out.boot = await ev(`(function(){
          var svg=document.getElementById('canvas'), cw=document.getElementById('canvasWrap');
          return {nodes:document.querySelectorAll('g.node').length, sel:(document.getElementById('stSel')||{}).textContent,
                  svgW:svg?svg.clientWidth:null, svgH:svg?svg.clientHeight:null,
                  wrapW:cw?cw.clientWidth:null, wrapH:cw?cw.clientHeight:null};
        })()`);
        // Center the content first (the Fit button) so nodes are inside the viewport.
        await ev(`(function(){var b=document.getElementById('zoomFit'); if(b){b.click(); return 'fit';} return 'no-fit-btn';})()`);
        await sleep(400);
        out.pos = {};
        for (const id of ['n1', 'n2', 'n3']) out.pos[id] = await nodePos(id);

        const p1 = out.pos.n1, p2 = out.pos.n2, p3 = out.pos.n3;
        out.steps = [];
        await click(p1.x, p1.y, false);            // plain select R1
        out.steps.push(['plain R1', await state()]);
        await sleep(500);                          // clear dbl-press window
        await click(p2.x, p2.y, true);             // ctrl+click R2
        out.steps.push(['ctrl R2', await state()]);
        await sleep(500);
        await click(p3.x, p3.y, true);             // ctrl+click R3
        out.steps.push(['ctrl R3', await state()]);
        await sleep(500);
        await click(p1.x, p1.y, true);             // ctrl+click R1 again -> toggle OFF?
        out.steps.push(['ctrl R1 (toggle off)', await state()]);
        await sleep(500);
        await click(p2.x, p2.y, true);             // back on
        out.steps.push(['ctrl R2 (re-add)', await state()]);
        // rapid same-node ctrl+clicks (<450ms apart): must TOGGLE, never open
        // the label editor (the dbl-press rename window runs before the ctrl
        // branch — suspected bug).
        await click(p3.x, p3.y, true);
        await sleep(140);
        await click(p3.x, p3.y, true);
        out.steps.push(['rapid ctrl R3 x2', Object.assign(await state(), { labelEditorOpen: await ev(`!!document.querySelector('#canvasWrap input, #labelEditor input') || (document.activeElement && document.activeElement.tagName === 'INPUT')`) })]);
        await sleep(500);
        // macOS-style ctrl+click arrives as a SECONDARY click (button 2) — must
        // still toggle the multi-selection, not fall through.
        await click(p1.x, p1.y, true, 'right');
        out.steps.push(['ctrl+RIGHT R1 (expect Sel: 2)', await state()]);
        await sleep(500);
        // Some touchpad/WM configs deliver ctrl+click as MIDDLE-click (button 1)
        // — must toggle, not start a pan gesture.
        await click(p2.x, p2.y, true, 'middle');
        out.steps.push(['ctrl+MIDDLE R2 (expect Sel: 3)', await state()]);
        await sleep(500);
        // Escape clears any multi-selection + label editor -> deterministic reset.
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
        await sleep(150);
        // reset to a known state: plain-click R1 (primary), then ctrl+click R2
        // (member) -> Sel: 2.
        await click(p1.x, p1.y, false);
        await sleep(500);
        await click(p2.x, p2.y, true);
        out.steps.push(['reset: plain R1 + ctrl R2', await state()]);
        // group drag: plain drag from the primary moves primary + members.
        // Delta = (+90,-90)px = exactly 2cm each axis so grid-snap can't eat it.
        await sleep(500);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p1.x, y: p1.y, button: 'left', clickCount: 1 });
        await sleep(60);
        for (let k = 1; k <= 5; k++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p1.x + 18 * k, y: p1.y - 18 * k, button: 'left' }); await sleep(30); }
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p1.x + 90, y: p1.y - 90, button: 'left', clickCount: 1 });
        await sleep(200);
        out.steps.push(['after group drag from R1', await state()]);
        out.moved = await ev(`(function(){
          function tf(id){var g=document.querySelector('g.node[data-id="'+id+'"]');return g?g.getAttribute('transform'):null;}
          return {n1:tf('n1'), n2:tf('n2'), n3:tf('n3')};
        })()`);
        out.errs = await ev(`window.__errs.slice(-5)`);
        out.console = CONSOLE.slice(-8);
        console.log(JSON.stringify(out, null, 1));
      } catch (e) {
        console.log('PROBE FAIL: ' + e.message);
      } finally {
        proc.kill(); server.close(); process.exit(0);
      }
    }, 1200);
  });
}
main();
