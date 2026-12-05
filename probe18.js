// Round 17 probe: boot the REAL dialog in a faithful host wrapper and measure
// (a) the equation overlay position vs the node anchor vs the edge endpoints,
// (b) ctrl+click multi-select through the REAL hit path (elementFromPoint).
'use strict';
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');
const SHELL = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell';
const DIST = '/home/cagin/Documents/Certifications/Joplin_TikZPlugin/dist';

// --- model: router + equation + edges (mirrors the user's screenshot) ---
const MODEL = {
  nodes: [
    { id: 'n1', type: 'router', x: 2, y: 6, label: 'R1' },
    { id: 'n2', type: 'text', x: 5, y: 2, label: '$$\\frac{a}{b}$$' },
    { id: 'n3', type: 'server', x: 9, y: 6.5, label: 'S1' },
  ],
  edges: [
    { from: 'n1', to: 'n2', label: '', dashed: false },
    { from: 'n3', to: 'n2', label: '', dashed: false },
  ],
};
const INIT = { figures: [{ model: MODEL, dirty: false }], active: 0, isNew: false, hadModel: true, build: 'probe17' };

function buildHost() {
  const idx = fs.readFileSync(DIST + '/index.js', 'utf8');
  const i = idx.indexOf('<!DOCTYPE html>');
  const dialog = idx.slice(i, idx.indexOf('</html>', i) + 7);
  // The dialog head carries the whole UI stylesheet as a raw template literal:
  // newlines are literal `\n` escapes there, so pull the style CONTENT out and
  // unescape it before injecting (otherwise the CSS parses as one long broken
  // token stream and the canvas stays at its 300x150 default size).
  const headStart = dialog.indexOf('<head>') + 6;
  const headEnd = dialog.indexOf('</head>');
  const headRaw = dialog.slice(headStart, headEnd);
  const cssM = headRaw.match(/<style>([\s\S]*?)<\/style>/);
  const css = cssM ? cssM[1].replace(/\\n/g, '\n').replace(/\\(['"\\])/g, '$1') : '';
  const inner = dialog.slice(dialog.indexOf('<body>') + 6, dialog.indexOf('</body>'))
    // The raw template still has the escaped `<\/script>` and the unresolved
    // `${e}` placeholder: in the real dialog the template literal evaluates
    // first. Strip the inert init script (the probe supplies the init via
    // webviewApi) and unescape any other closing tags.
    .replace(/<script>window\.__TIKZ_INIT__=\$\{e\};<\/script>/, '')
    .replace(/<\\\/script>/g, '</script>');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="katex.min.css">
<style>html,body{margin:0;height:100%;background:#1e1e1e}#joplin-plugin-content-root,#content{height:100%}</style>
<style>${css}</style>
</head><body>
<div id="joplin-plugin-content-root"><div id="content">${inner}</div></div>
<script>window.__traces=[];window.__errs=[];
window.onerror=function(m,s,l,c){window.__errs.push('onerror:'+m+' @'+l+':'+c);};
window.addEventListener('unhandledrejection',function(e){window.__errs.push('rejection:'+(e.reason&&e.reason.message||e.reason));});
window.webviewApi={postMessage:function(m){if(m&&m.type==='tikzCanvas:getInit')return Promise.resolve(${JSON.stringify(INIT)});if(m&&m.type==='tikzCanvas:log')window.__traces.push(m.msg);return Promise.resolve(null);}};</script>
<script src="katex.min.js"></script>
<script src="canvasView.js"></script>
</body></html>`;
}

function main() {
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
  server.listen(8931, () => {
    const proc = spawn(SHELL, ['--remote-debugging-port=9223', '--no-sandbox', '--headless', '--disable-gpu', '--window-size=1280,860', 'about:blank'], { stdio: 'ignore' });
    const CONSOLE = [];
    setTimeout(async () => {
      try {
        const list = await fetch('http://127.0.0.1:9223/json/list').then(r => r.json());
        const page = list.find(t => t.type === 'page');
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        let id = 0; const pend = {};
        const send = (method, params) => new Promise(res => { const i = ++id; pend[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
        ws.onmessage = (m) => {
          const d = JSON.parse(m.data);
          if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; return; }
          if (d.method === 'Runtime.exceptionThrown') CONSOLE.push('EXC: ' + JSON.stringify({text: d.params.exceptionDetails.text, desc: d.params.exceptionDetails.exception && d.params.exceptionDetails.exception.description, line: d.params.exceptionDetails.lineNumber, col: d.params.exceptionDetails.columnNumber, url: d.params.exceptionDetails.url}).slice(0, 600));
          if (d.method === 'Log.entryAdded') CONSOLE.push('LOG: ' + d.params.entry.level + ' ' + d.params.entry.text);
          if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(d.params.type)) CONSOLE.push(d.params.type + ': ' + d.params.args.map(a => a.value || a.description || '').join(' ').slice(0, 300));
        };
        await new Promise(r => ws.onopen = r);
        await send('Runtime.enable');
        await send('Log.enable');
        await send('Page.enable');
        await send('Page.navigate', { url: 'http://127.0.0.1:8931/host' });
        await new Promise(r => setTimeout(r, 2600));
        const ev = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
          return r.result.result && r.result.result.value !== undefined ? r.result.result.value : r.result;
        };
        const out = {};
        out.boot = await ev(`(function(){
          var errs=window.__errs||[]; var svg=document.getElementById('canvas');
          var cs=svg?getComputedStyle(svg):null;
          var cw=document.getElementById('canvasWrap');
          return {svg:!!svg, nodes:document.querySelectorAll('g.node').length, mathOv:document.querySelectorAll('.math-overlay').length,
                  katex:typeof window.katex!=='undefined', sel:(document.getElementById('stSel')||{}).textContent,
                  sheets:document.styleSheets.length, canvasW:cs?cs.width:null, canvasH:cs?cs.height:null,
                  wrapW:cw?getComputedStyle(cw).width:null,
                  traces:(window.__traces||[]).slice(-6), errs:errs.slice(-6)};
        })()`);
        // --- A: equation geometry ---
        out.geo = await ev(`(function(){
          var svg=document.getElementById('canvas');
          var ov=document.querySelector('.math-overlay');
          var g2=document.querySelector('g.node[data-id="n2"]');
          var edgeLines=[].map.call(document.querySelectorAll('#edges g.edge line.edge-line'),function(l){return {x1:+l.getAttribute('x1'),y1:+l.getAttribute('y1'),x2:+l.getAttribute('x2'),y2:+l.getAttribute('y2')}});
          var vp=document.getElementById('viewport');
          var t=vp?vp.getAttribute('transform'):'';
          var m=t.match(/translate\\(([-\\d.]+)[, ]+([-\\d.]+)\\) scale\\(([-\\d.]+)\\)/);
          var panX=m?+m[1]:NaN, panY=m?+m[2]:NaN, zoom=m?+m[3]:NaN, PX=45;
          var ax=5*PX*zoom+panX, ay=-2*PX*zoom+panY;
          var svgR=svg.getBoundingClientRect();
          var ovR=ov?ov.getBoundingClientRect():null;
          var g2R=g2?g2.getBoundingClientRect():null;
          // edge endpoint in viewport coords
          var ep = edgeLines.length? {x: edgeLines[0].x2*zoom+panX+svgR.left, y: edgeLines[0].y2*zoom+panY+svgR.top} : null;
          var ovC = ovR? {x:ovR.x+ovR.width/2, y:ovR.y+ovR.height/2} : null;
          var g2C = g2R? {x:g2R.x+g2R.width/2, y:g2R.y+g2R.height/2} : null;
          return {anchor:{x:ax+svgR.left,y:ay+svgR.top}, ovCenter:ovC, g2Center:g2C, ovStyle:ov?{left:ov.style.left,top:ov.style.top,fs:ov.style.fontSize}:null,
                  edgeEnd:ep, edgeLines:edgeLines.length, vpT:t};
        })()`);
        // --- B: link FROM the equation to the router (the user's flow) ---
        out.link = await ev(`(function(){
          var svg=document.getElementById('canvas');
          var res={};
          // arm the edge tool via the library card (tool 'edge')
          var card=document.querySelector('.lib-card[data-tool="edge"]')||document.querySelector('[data-tool="edge"]');
          if(card) card.dispatchEvent(new MouseEvent('click',{bubbles:true}));
          res.toolArmed=!!card;
          var g2=document.querySelector('g.node[data-id="n2"]');
          var g1=document.querySelector('g.node[data-id="n1"]');
          g2.scrollIntoView({block:'center'});
          var r2=g2.getBoundingClientRect(), r1=g1.getBoundingClientRect();
          var sx=r2.x+r2.width/2, sy=r2.y+r2.height/2;
          var tx=r1.x+r1.width/2, ty=r1.y+r1.height/2;
          var o1={bubbles:true,cancelable:true,pointerId:711,button:0,buttons:1,clientX:sx,clientY:sy};
          var el1=document.elementFromPoint(sx,sy);
          res.hit1=el1?el1.tagName+'.'+(el1.getAttribute('class')||''):'none';
          if(el1) el1.dispatchEvent(new PointerEvent('pointerdown',o1));
          for(var i=1;i<=8;i++){ var px=sx+(tx-sx)*i/8, py=sy+(ty-sy)*i/8; var o={bubbles:true,cancelable:true,pointerId:711,button:0,buttons:1,clientX:px,clientY:py}; svg.dispatchEvent(new PointerEvent('pointermove',o)); }
          var o2={bubbles:true,cancelable:true,pointerId:711,button:0,buttons:1,clientX:tx,clientY:ty};
          svg.dispatchEvent(new PointerEvent('pointerup',o2));
          res.edges=(window.__stNodes||0);
          var st=document.getElementById('stNodes');
          res.stNodes=st?st.textContent:null;
          res.edgeCount=document.querySelectorAll('#edges g.edge').length;
          return res;
        })()`);
        // --- C: resize the equation via the corner handle ---
        out.resize = await ev(`(function(){
          var svg=document.getElementById('canvas');
          var res={};
          var g2=document.querySelector('g.node[data-id="n2"]');
          var r2=g2.getBoundingClientRect();
          var cx=r2.x+r2.width/2, cy=r2.y+r2.height/2;
          // plain click to select
          var el=document.elementFromPoint(cx,cy);
          if(el){ var o={bubbles:true,cancelable:true,pointerId:800,button:0,buttons:1,clientX:cx,clientY:cy}; el.dispatchEvent(new PointerEvent('pointerdown',o)); el.dispatchEvent(new PointerEvent('pointerup',o)); }
          res.sel=(document.getElementById('stSel')||{}).textContent;
          var h=document.querySelector('#overlay .sel-handle');
          res.hasHandle=!!h;
          if(h){ var hr=h.getBoundingClientRect(); var hx=hr.x+hr.width/2, hy=hr.y+hr.height/2;
            var o1={bubbles:true,cancelable:true,pointerId:801,button:0,buttons:1,clientX:hx,clientY:hy};
            h.dispatchEvent(new PointerEvent('pointerdown',o1));
            svg.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,cancelable:true,pointerId:801,button:0,buttons:1,clientX:hx+40,clientY:hy+40}));
            svg.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,cancelable:true,pointerId:801}));
          }
          var ov=document.querySelector('.math-overlay');
          res.ovFs=ov?ov.style.fontSize:null;
          res.ovLeft=ov?ov.style.left:null;
          res.ovTop=ov?ov.style.top:null;
          var ovR=ov?ov.getBoundingClientRect():null;
          res.ovCenter=ovR?{x:Math.round(ovR.x+ovR.width/2),y:Math.round(ovR.y+ovR.height/2)}:null;
          return res;
        })()`);
        console.log('PROBE18 ' + JSON.stringify(out, null, 1)); console.log('CONSOLE:', JSON.stringify(CONSOLE.slice(0, 8), null, 1));
        console.log('PROBE18 ' + JSON.stringify(out, null, 1)); console.log('CONSOLE:', JSON.stringify(CONSOLE.slice(0,12), null, 1));
        proc.kill(); server.close(); process.exit(0);
      } catch (e) { console.error('PROBE FAIL', e); proc.kill(); server.close(); process.exit(1); }
    }, 1200);
  });
}
main();
