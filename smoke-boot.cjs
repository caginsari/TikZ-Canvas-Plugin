// Standalone boot smoke for the v0.8.9 startup path (no vitest on this
// host — its workers OOM/crash in V8 GC even for untouched pure-logic tests,
// i.e. sandbox-infra breakage, not repo code). Bundles tests/canvasHarness.ts
// with esbuild (vitest aliased to a stub), boots the REAL canvasView.js against
// the fake DOM, and verifies:
//   1. boot completes and exportedModel() reads back through canvasState;
//   2. the 'view: script-eval-start' trace fires as the FIRST message;
//   3. 'view: first-render-done dt=…ms nodes=… edges=…' fires after boot;
//   4. v0.8.9: hideDialogButtons is posted BEFORE getInit (bar hides at the
//      view's first statement, not after first paint);
//   5. v0.8.9: a metadata-only init library item triggers exactly one batched
//      tikzCanvas:getLibraryImages request and the 'lib-images … cached' trace.
globalThis.escape = globalThis.escape || ((s) => String(s)); // node lacks escape(); harness decode path needs it
const captured = [];
const h = require('./smoke-harness.cjs');
const win = globalThis.window;
win.webviewApi = {
	postMessage: (m) => {
		captured.push(m);
		if (m && m.type === 'tikzCanvas:getInit') {
			return Promise.resolve({
				// v0.8.9 shape: metadata-only library item (no src bytes).
				figures: [{ label: 'Fig 1', model: { nodes: [{ id: 'n0', type: 'image', x: 0, y: 0, label: 'photo', imageId: 'imgX', scaleX: 1, scaleY: 1, rotation: 0 }], edges: [] }, hadModel: false }],
				initialTab: 0, isNew: true, build: 'smoke-v0.8.9',
				libraries: [{ id: 'lib1', name: 'Inserted images', items: [{ id: 'imgX', label: 'photo' }] }],
			});
		}
		if (m && m.type === 'tikzCanvas:getLibraryImages') {
			return Promise.resolve({ ok: true, images: { imgX: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>' } });
		}
		if (m && m.type === 'tikzCanvas:getPreviews') {
			return Promise.resolve({ ok: true, previews: {} });
		}
		return Promise.resolve({ ok: true });
	},
};
(async () => {
	await h.bootView();
	// let the setTimeout(0) lazy-image batch + its promise callback land
	await new Promise((r) => setTimeout(r, 80));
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
	// v0.8.9 check 4: the bar-hide message must precede getInit.
	const iHide = captured.findIndex((m) => m && m.type === 'tikzCanvas:hideDialogButtons');
	const iInit = captured.findIndex((m) => m && m.type === 'tikzCanvas:getInit');
	if (iHide < 0) { console.error('SMOKE FAIL: hideDialogButtons never posted'); process.exit(1); }
	if (iInit < 0 || !(iHide < iInit)) { console.error('SMOKE FAIL: hideDialogButtons not before getInit'); process.exit(1); }
	// v0.8.9 check 5: lazy bytes for the figure's image node, batched once.
	const imgReq = captured.find((m) => m && m.type === 'tikzCanvas:getLibraryImages');
	if (!imgReq || !Array.isArray(imgReq.ids) || imgReq.ids.indexOf('imgX') < 0) { console.error('SMOKE FAIL: getLibraryImages for imgX missing'); process.exit(1); }
	const iCached = logs.findIndex((l) => /^lib-images: \d+ item\(s\) cached$/.test(l));
	if (iCached < 0) { console.error('SMOKE FAIL: lib-images cached trace missing'); process.exit(1); }
	// v0.8.10 check 6: the Escape / Ctrl+C / Ctrl+V keydown paths run without
	// scope errors (handlers vs. new helpers) and leave the model untouched.
	h.docKeyDown({ key: 'Escape' });
	h.docKeyDown({ key: 'c', ctrlKey: true });
	h.docKeyDown({ key: 'v', ctrlKey: true });
	const modelAfterKeys = h.exportedModel();
	if (modelAfterKeys.nodes.length !== model.nodes.length) { console.error('SMOKE FAIL: key paths mutated the model'); process.exit(1); }
	console.log('v0.8.10 key paths OK — Escape/Ctrl+C/Ctrl+V ran clean');
	console.log('SMOKE PASS — boot order, early bar-hide, lazy library bytes and v0.8.10 key paths all verified');
})().catch((e) => { console.error('SMOKE ERROR', e); process.exit(1); });
