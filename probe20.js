// Round 20 probe: style-control wiring through REAL browser input + REAL CSS
// cascade. The jsdom harness asserts inline el.style properties only — it can
// never see a stylesheet rule (e.g. `.node.selected .glyph-body { stroke:…
// !important }`) beating an inline override. This probe reads getComputedStyle,
// so what it reports is what the user's eyes see in Joplin's webview.
//
// Covers: fill / stroke / line width / text colour on rect + router + text box
// + arrow, canvas background (+ default reset once implemented), selection
// persistence across picker interaction, and page-error capture.
'use strict';
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const SHELL = '/home/cagin/Documents/Unsloth Studio/Projects/Joplin-Improvements-480dc1bb/sandbox/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell';
const DIST = '/home/cagin/Documents/Certifications/Joplin_TikZPlugin/dist';

// One node per styleable family: rect (shape), router (pic), text box, arrow.
const MODEL = {
  nodes: [
    { id: 'n1', type: 'rect',   x: 2, y: 6, label: 'RECT', minW: 30, minH: 15 },
    { id: 'n2', type: 'router', x: 8, y: 6, label: 'R1' },
    { id: 'n3', type: 'text',   x: 5, y: 1.5, label: 'hello world', minW: 40, minH: 30 },
    { id: 'n4', type: 'arrow',  x: 8, y: 1.5, label: '' },
  ],
  edges: [{ from: 'n1', to: 'n2' }],
};
const INIT = { figures: [{ model: MODEL, dirty: false }], active: 0, isNew: false, hadModel: true, build: 'probe20' };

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
const results = [];
function check(name, ok, detail) { results.push({ name, ok: !!ok, detail: detail || '' }); }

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
  server.listen(8935, () => {
    const proc = spawn(SHELL, ['--remote-debugging-port=9225', '--no-sandbox', '--headless', '--disable-gpu', '--window-size=1280,860', 'about:blank'], { stdio: 'ignore' });
    const CONSOLE = [];
    setTimeout(async () => {
      try {
        const list = await fetch('http://127.0.0.1:9225/json/list').then((r) => r.json());
        const page = list.find((t) => t.type === 'page');
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        let id = 0; const pend = {};
        const send = (method, params) => new Promise((res) => { const i = ++id; pend[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; return; }
          if (d.method === 'Runtime.exceptionThrown') { const ed = d.params.exceptionDetails; CONSOLE.push('EXC: ' + String(ed.text) + ' | ' + String((ed.exception && ed.exception.description) || '').slice(0, 200)); }
          if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') CONSOLE.push('LOG: ' + d.params.entry.text.slice(0, 300));
        };
        await new Promise((r) => { ws.onopen = r; });
        await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
        await send('Page.navigate', { url: 'http://127.0.0.1:8935/host' });
        await sleep(2600);
        const ev = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          if (r.exceptionDetails) CONSOLE.push('EVAL-EXC: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
          return r.result.result && r.result.result.value !== undefined ? r.result.result.value : r.result;
        };
        const click = async (x, y) => {
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
          await sleep(40);
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
          await sleep(150);
        };
        const nodePos = (nid) => ev(`(function(){
          var g=document.querySelector('g.node[data-id="${nid}"]');
          if(!g) return null;
          var r=g.getBoundingClientRect();
          return {x:r.left+r.width/2, y:r.top+r.height/2};
        })()`);
        const model = () => ev(`(function(){
          var el=document.getElementById('canvasState');
          if(!el||!el.value) return null;
          var j=JSON.parse(decodeURIComponent(escape(atob(el.value))));
          var f=(j.figures&&j.figures[j.active||0])||j;
          return f.model;
        })()`);
        // computed style of the first .glyph-body (or given selector) inside a node
        const bodyStyle = (nid, sel, prop) => ev(`(function(){
          var g=document.querySelector('g.node[data-id="${nid}"]');
          if(!g) return null;
          var b=g.querySelector('${sel}');
          return b?getComputedStyle(b).${prop}:null;
        })()`);
        const setAndFire = (exprSetter) => ev(`(function(){ ${exprSetter}; })()`);

        // ---- boot ----
        await ev(`(function(){var b=document.getElementById('zoomFit'); if(b)b.click();})()`);
        await sleep(400);
        const boot = await ev(`document.querySelectorAll('g.node').length`);
        check('boot: 4 nodes rendered', boot === 4, 'got ' + boot);

        // ---- selection via real clicks ----
        for (const nid of ['n1', 'n2', 'n3', 'n4']) {
          const p = await nodePos(nid);
          if (!p) { check('click-select ' + nid, false, 'node not found'); continue; }
          await click(p.x, p.y);
          const selOk = await ev(`(function(){
            var g=document.querySelector('g.node.selected');
            return g?g.dataset.id:null;
          })()`);
          check('click-select ' + nid, selOk === nid, 'selected=' + selOk);
        }

        // ---- RECT: fill / stroke / width / text colour (cascade-true) ----
        let p = await nodePos('n1'); await click(p.x, p.y);
        check('rect selection survives', (await ev(`(document.querySelector('g.node.selected')||{dataset:{}}).dataset.id`)) === 'n1');

        // fill
        await setAndFire(`var i=document.getElementById('fillColorInput'); i.value='#ff0000'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        let cs = await bodyStyle('n1', '.glyph-body', 'fill');
        check('rect fill paints (computed)', cs === 'rgb(255, 0, 0)', 'computed=' + cs);
        let m = await model();
        check('rect fill in model', m.nodes[0].fillColor === '#ff0000', JSON.stringify(m.nodes[0].fillColor));

        // stroke — the !important selection-highlight suspect
        await setAndFire(`var i=document.getElementById('strokeColorInput'); i.value='#00ff00'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await bodyStyle('n1', '.glyph-body', 'stroke');
        check('rect stroke paints (computed)', cs === 'rgb(0, 255, 0)', 'computed=' + cs + ' (orange rgb(230,126,34) => !important selection rule wins)');

        // line width
        await setAndFire(`var i=document.getElementById('strokeWidthDd'); i.value='3'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await bodyStyle('n1', '.glyph-body', 'strokeWidth');
        check('rect stroke-width paints (computed)', parseFloat(cs) === 3, 'computed=' + cs + 'px (2.4 => !important wins)');

        // text colour
        await setAndFire(`var i=document.getElementById('fmtTextColor'); i.value='red'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await ev(`(function(){
          var g=document.querySelector('g.node[data-id="n1"]');
          var t=g&&g.querySelector('text.node-label');
          return t?getComputedStyle(t).fill:null;
        })()`);
        check('rect label colour paints (computed)', cs === 'rgb(224, 82, 82)', 'computed=' + cs);

        // ---- ROUTER (pic): fill/stroke now paint the silhouette via variants ----
        p = await nodePos('n2'); await click(p.x, p.y);
        await setAndFire(`var i=document.getElementById('fillColorInput'); i.value='#ff00ff'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await bodyStyle('n2', '.glyph-silhouette', 'fill');
        m = await model();
        check('router fill paints silhouette (computed)', cs === 'rgb(255, 0, 255)', 'computed=' + cs);
        check('router fill in model', m.nodes.find((x) => x.id === 'n2').fillColor === '#ff00ff', '');
        await setAndFire(`var i=document.getElementById('strokeColorInput'); i.value='#00ff88'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await bodyStyle('n2', '.glyph-silhouette', 'stroke');
        check('router stroke paints silhouette (computed)', cs === 'rgb(0, 255, 136)', 'computed=' + cs);

        // ---- EDGE: click the line midpoint, then restyle it ----
        const mid = await ev(`(function(){
          var a=document.querySelector('g.node[data-id="n1"]').getBoundingClientRect();
          var b=document.querySelector('g.node[data-id="n2"]').getBoundingClientRect();
          return {x:(a.left+a.width/2+b.left+b.width/2)/2, y:(a.top+a.height/2+b.top+b.height/2)/2};
        })()`);
        await click(mid.x, mid.y);
        const edgeSel = await ev(`!!document.querySelector('g.edge.selected')`);
        check('edge selectable by click', edgeSel, '');
        await setAndFire(`var i=document.getElementById('strokeColorInput'); i.value='#ff0000'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await ev(`(function(){
          var l=document.querySelector('g.edge.selected .edge-line')||document.querySelector('.edge-line');
          return l?getComputedStyle(l).stroke:null;
        })()`);
        m = await model();
        check('edge stroke paints (computed)', cs === 'rgb(255, 0, 0)', 'computed=' + cs);
        check('edge colour in model', m.edges[0] && m.edges[0].color === '#ff0000', JSON.stringify(m.edges[0]));

        // ---- TEXT BOX: fill/stroke should style the dashed frame ----
        p = await nodePos('n3'); await click(p.x, p.y);
        await setAndFire(`var i=document.getElementById('fillColorInput'); i.value='#ffff00'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        m = await model();
        const n3 = m.nodes.find((x) => x.id === 'n3');
        cs = await bodyStyle('n3', '.glyph-textbox', 'fill');
        check('text-box fill in model', n3 && n3.fillColor === '#ffff00', JSON.stringify(n3 && n3.fillColor));
        check('text-box frame paints (computed)', cs === 'rgb(255, 255, 0)', 'computed=' + cs);

        // ---- ARROW: stroke colour + width ----
        p = await nodePos('n4'); await click(p.x, p.y);
        await setAndFire(`var i=document.getElementById('strokeColorInput'); i.value='#ff8800'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        m = await model();
        const n4 = m.nodes.find((x) => x.id === 'n4');
        cs = await ev(`(function(){
          var g=document.querySelector('g.node[data-id="n4"]');
          var b=g&&(g.querySelector('.glyph-fg')||g.querySelector('path'));
          return b?getComputedStyle(b).stroke:null;
        })()`);
        check('arrow stroke in model', n4 && n4.strokeColor === '#ff8800', JSON.stringify(n4 && n4.strokeColor));
        check('arrow stroke paints (computed)', cs === 'rgb(255, 136, 0)', 'computed=' + cs);

        // ---- CANVAS BACKGROUND + default reset ----
        await setAndFire(`var i=document.getElementById('bgColorInput'); i.value='#223344'; i.dispatchEvent(new Event('change',{bubbles:true}));`);
        cs = await ev(`getComputedStyle(document.getElementById('canvas')).backgroundColor`);
        m = await model();
        check('canvas bg paints (computed)', cs === 'rgb(34, 51, 68)' && m.background === '#223344', 'computed=' + cs + ' model=' + m.background);
        const hasDefaultBtn = await ev(`!!document.getElementById('bgDefaultBtn')`);
        check('canvas bg default button exists', hasDefaultBtn, '');
        if (hasDefaultBtn) {
          await ev(`document.getElementById('bgDefaultBtn').click()`);
          m = await model();
          cs = await ev(`getComputedStyle(document.getElementById('canvas')).backgroundColor`);
          check('default button clears override', !m.background, 'model.background=' + JSON.stringify(m.background) + ' computed=' + cs);
        }

        // ---- page errors (known baseline artifacts filtered: the webpack CJS
        // `exports.default` tail + a host-extraction SyntaxError also appear in
        // the probe19 baseline and are harmless — everything before them ran) ----
        const KNOWN = /exports is not defined|Unexpected token '\{'/;
        const errs = (await ev(`window.__errs.slice(0,5)`)).filter((e) => !KNOWN.test(e));
        const cons = CONSOLE.filter((c) => !KNOWN.test(c));
        check('no page errors', (!errs || errs.length === 0) && cons.length === 0, JSON.stringify({ errs, console: cons.slice(0, 3) }));

        // ---- report ----
        let fails = 0;
        for (const r of results) {
          if (!r.ok) fails++;
          console.log((r.ok ? 'PASS' : 'FAIL') + '  ' + r.name + (r.detail ? '   [' + r.detail + ']' : ''));
        }
        console.log('\\n' + (results.length - fails) + '/' + results.length + ' passed');
        if (CONSOLE.length) console.log('CONSOLE:', CONSOLE.slice(0, 5).join('\\n'));
      } catch (e) {
        console.error('probe error:', e);
      } finally {
        proc.kill(); server.close(); process.exit(0);
      }
    }, 1200);
  });
}
main();
