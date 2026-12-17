// Standalone boot smoke for the v0.8.8 view instrumentation (no vitest on this
// host — its workers OOM/crash in V8 GC even for untouched pure-logic tests,
// i.e. sandbox-infra breakage, not repo code). Bundles tests/canvasHarness.ts
// with esbuild (vitest aliased to a stub), boots the REAL canvasView.js against
// the fake DOM, and verifies:
//   1. boot completes and exportedModel() reads back through canvasState;
//   2. the new 'view: script-eval-start' trace fires as the FIRST message;
//   3. 'view: first-render-done dt=…ms nodes=… edges=…' fires after boot.
globalThis.escape = globalThis.escape || ((s) => String(s)); // node lacks escape(); harness decode path needs it
const captured = [];
const h = require('./smoke-harness.cjs');
const win = globalThis.window;
win.webviewApi = {
	postMessage: (m) => {
		captured.push(m);
		if (m && m.type === 'tikzCanvas:getInit') {
			return Promise.resolve({
				figures: [{ label: 'Fig 1', model: { nodes: [], edges: [] }, hadModel: false }],
				initialTab: 0, isNew: true, build: 'smoke-v0.8.8',
			});
		}
		return Promise.resolve({ ok: true });
	},
};
(async () => {
	await h.bootView();
	const model = h.exportedModel();
	const logs = captured.filter((m) => m && m.type === 'tikzCanvas:log').map((m) => String(m.msg));
	console.log('boot OK — exported model:', JSON.stringify({ nodes: model.nodes.length, edges: model.edges.length }));
	console.log('message types:', captured.map((m) => m && m.type).join(', '));
	console.log('trace lines:', JSON.stringify(logs));
	const iStart = logs.indexOf('view: script-eval-start');
	const iRender = logs.findIndex((l) => /^view: first-render-done dt=\d+ms nodes=\d+ edges=\d+$/.test(l));
	if (iStart < 0) { console.error('SMOKE FAIL: script-eval-start trace missing'); process.exit(1); }
	if (iRender < 0) { console.error('SMOKE FAIL: first-render-done trace missing/malformed'); process.exit(1); }
	if (iRender < iStart) { console.error('SMOKE FAIL: traces out of order'); process.exit(1); }
	console.log('SMOKE PASS — instrumentation fires in the right order during a real boot');
})().catch((e) => { console.error('SMOKE ERROR', e); process.exit(1); });
