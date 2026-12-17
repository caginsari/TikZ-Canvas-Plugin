// Vitest-free verification for the v0.9.0 label-placement feature + the
// no-fill/z-order regressions (this host's vitest workers OOM even on untouched
// files — CI is the real gate; this script is the local proof).
// Bundles tests/canvasHarness.ts against the REAL canvasView.js (smoke-harness.cjs)
// and drives it like Joplin's dialog would.
globalThis.escape = globalThis.escape || ((s) => String(s));
const h = require('./smoke-harness.cjs');
const win = globalThis.window;

const INIT = {
	figures: [{
		label: 'F', hadModel: true,
		model: {
			nodes: [
				{ id: 'rc', type: 'rect', x: -4, y: 0, label: 'RECT1' },
				{ id: 'n1', type: 'rect', x: -2, y: 0, label: 'A' },
				{ id: 'n2', type: 'rect', x: 0, y: 0, label: 'B' },
				{ id: 'n3', type: 'rect', x: 2, y: 0, label: 'C' },
				{ id: 'im', type: 'image', x: 4, y: 0, label: 'photo', imageId: 'imgX' },
			],
			edges: [
				{ from: 'n1', to: 'n2', label: '', dashed: false },
				{ from: 'n2', to: 'n3', label: '', dashed: false },
			],
		},
	}],
	initialTab: 0,
};

win.webviewApi = { postMessage: async (m) => {
	if (m && m.type === 'tikzCanvas:getInit') return Promise.resolve(INIT);
	return Promise.resolve({ ok: true });
} };

let failures = 0;
function check(name, cond, extra) {
	if (cond) console.log('  ok  ' + name);
	else { failures++; console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + extra : '')); }
}
const flush = () => new Promise((r) => setTimeout(r, 0));

function layer() {
	const svg = h.registry['canvas'];
	const vp = svg.children.find((c) => c._attrs && c._attrs.id === 'viewport');
	return vp.children.find((c) => c._attrs && c._attrs.id === 'nodes');
}
function nodeEl(id) { return layer().children.find((c) => c.dataset && c.dataset.id === id); }
function labelOf(id) { return nodeEl(id).children.find((c) => c.tagName === 'TEXT'); }
function bodyOf(id) {
	return nodeEl(id).children.find((c) => String(c.getAttribute ? c.getAttribute('class') || '' : '').indexOf('glyph-body') !== -1);
}

(async () => {
	await h.bootView();
	await flush();
	const model = () => h.exportedModel();
	const order = () => model().nodes.map((n) => n.id).join(',');
	const edgeOrder = () => model().edges.map((e) => e.from + '-' + e.to).join(',');

	console.log('label placement (canvas + inspector):');
	h.fire(nodeEl('rc'), 'pointerdown', {});
	await flush();
	const sel = h.registry['gsLabelPos'];
	check('inspector Label select present', !!sel);
	check('select starts on Auto', sel && sel.value === 'auto', sel && sel.value);
	const yAuto = Number(labelOf('rc')._attrs.y);
	sel.value = 'above'; h.fire(sel, 'change', {}); await flush();
	check('model carries labelPos=above', model().nodes[0].labelPos === 'above', JSON.stringify(model().nodes[0].labelPos));
	check('canvas label moved above the body', Number(labelOf('rc')._attrs.y) < yAuto, labelOf('rc')._attrs.y);
	sel.value = 'left'; h.fire(sel, 'change', {}); await flush();
	check('left flips text-anchor to end', labelOf('rc').style.textAnchor === 'end', labelOf('rc').style.textAnchor);
	sel.value = 'right'; h.fire(sel, 'change', {}); await flush();
	check('right flips text-anchor to start', labelOf('rc').style.textAnchor === 'start');
	sel.value = 'auto'; h.fire(sel, 'change', {}); await flush();
	check('auto clears the field', model().nodes[0].labelPos === undefined);

	console.log('no-fill sentinel:');
	h.fire(nodeEl('rc'), 'pointerdown', {}); await flush();
	const noneBtn = h.registry['inspFillNone'];
	check('Fill section has None button', !!noneBtn);
	noneBtn && h.fire(noneBtn, 'click', {}); await flush();
	check('None writes the sentinel', model().nodes[0].fillColor === 'none', model().nodes[0].fillColor);
	check('body paints transparent (stays clickable)', bodyOf('rc').style.fill === 'transparent', bodyOf('rc').style.fill);

	console.log('z-order with attached links:');
	h.fire(nodeEl('n1'), 'pointerdown', {}); await flush();
	check('baseline order', order() === 'rc,n1,n2,n3,im', order());
	h.fire(nodeEl('im'), 'pointerdown', {}); await flush();
	check('image nodes get no placement select', !h.registry['gsLabelPos'], String(h.registry['gsLabelPos']));
	h.fire(nodeEl('n1'), 'pointerdown', {}); await flush();
	h.fire(h.registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 }); await flush();
	const items = (h.registry['ctxMenu'] || { children: [] }).children.slice();
	function clickCtx(label) { const b = items.find((c) => c.textContent === label); if (!b) { check('ctx ' + label, false); return; } h.fire(b, 'click', {}); }
	check('menu offers Bring to front', items.some((c) => c.textContent === 'Bring to front'));
	clickCtx('Bring to front'); await flush();
	check('front pins the node last', order() === 'rc,n2,n3,im,n1', order());
	check('attached link travels with it', edgeOrder() === 'n2-n3,n1-n2', edgeOrder());
	h.fire(nodeEl('n1'), 'pointerdown', {}); await flush();
	h.fire(h.registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 }); await flush();
	const items2 = (h.registry['ctxMenu'] || { children: [] }).children.slice();
	const b2 = items2.find((c) => c.textContent === 'Send to back');
	b2 && h.fire(b2, 'click', {}); await flush();
	check('back pins the node first', order() === 'n1,rc,n2,n3,im', order());

	console.log(failures ? 'SMOKE FAIL: ' + failures : 'SMOKE OK — all label/no-fill/z-order checks green');
	process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
