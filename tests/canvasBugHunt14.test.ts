// Bug-hunt cycle 14 (v0.9.4) — gesture-level probes around the v0.9.1 surface:
// resize-handle drag with the g-swap, selection/drag AFTER a swap, undo/redo of
// z-order, export order vs the shared draw order, numeric font size via the
// Inspector input + format row, text-box minW live re-wrap. ONE boot per file.
import { describe, it, expect } from 'vitest';

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: false,
	initialTab: 0,
	figures: [{
		label: 'Figure', hadModel: false,
		model: {
			nodes: [
				{ id: 'rc', type: 'rect', x: 2, y: 2, label: 'R1' },
				{ id: 'rt', type: 'router', x: 6, y: 2, label: 'RT' },
				{ id: 'tx', type: 'text', x: 2, y: 5, label: 'hello world', minW: 20 },
			],
			edges: [{ from: 'rc', to: 'rt' }],
		},
	}],
};

import { bootView, exportedModel, fire, registry, svgEl, docKeyDown } from './canvasHarness';
import { generateTikz, drawOrderTokens } from '../src/tikzGen';

type El = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const contentLayer = (): El => svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
const overlay = (): El => svgEl.children[2];
function nodeGs(id: string): El[] { return contentLayer().children.filter((c: El) => c.dataset && c.dataset.id === id); }
function nodeG(id: string): El { return nodeGs(id)[0]; }
function labelOf(id: string): El {
	return nodeG(id).children.find((c: El) => String(c.getAttribute ? c.getAttribute('class') || '' : '').indexOf('node-label') !== -1);
}
function fontPxOf(lbl: El): string {
	const m = /font-size:([\d.]+)px/.exec(String(lbl.getAttribute ? lbl.getAttribute('style') || '' : ''));
	return m ? m[1] + 'px' : '';
}
const model = () => exportedModel();
const nodeById = (id: string) => model().nodes.find((n: any) => n.id === id);
let lastDown = { id: '', t: 0 };
async function sel(id: string): Promise<void> {
	const now = Date.now();
	if (lastDown.id === id && now - lastDown.t < 500) await sleep(500 - (now - lastDown.t));
	lastDown = { id: id, t: Date.now() };
	fire(nodeG(id), 'pointerdown', {});
	fire(svgEl, 'pointerup', {});
	await sleep(10);
}

describe('bug-hunt cycle 14', () => {
	it('resize drag, selection after g-swap, undo/redo of z, export order, numeric size, minW rewrap', async () => {
		await bootView();
		await sleep(20);

		// --- 1) resize-handle drag on the rect → DIMENSIONS in cm (v0.9.6) ----
		// Shapes no longer scale (TikZ scale= multiplies line width): the drag
		// writes widthCm/heightCm. The first visit fits the content (zoom ≠ 1),
		// so derive the screen geometry from the selection box.
		await sel('rc');
		const zoom = parseInt(String((registry['zoomPct'] as El).textContent), 10) / 100 || 1;
		const boxPts = (): number[][] => String(overlay().children.find((c: El) => c._classes && c._classes.has('sel-box')).getAttribute('points'))
			.trim().split(/\s+/).map((p) => p.split(',').map(Number));
		const boxCentre = (): number[] => {
			const pts = boxPts();
			return [(Math.min(...pts.map((p) => p[0])) + Math.max(...pts.map((p) => p[0]))) / 2,
				(Math.min(...pts.map((p) => p[1])) + Math.max(...pts.map((p) => p[1]))) / 2];
		};
		const nw = overlay().children.find((c: El) => c._classes && c._classes.has('sel-handle') && c.style.cursor === 'nwse-resize');
		expect(nw, 'nw resize handle').toBeTruthy();
		const nwPos = [Number(nw.getAttribute('x')) + 3.5, Number(nw.getAttribute('y')) + 3.5];
		const ctr0 = boxCentre();
		const cx = ctr0[0], cy = ctr0[1];
		fire(nw, 'pointerdown', {});
		// double the corner's distance from the centre → 2× the dimensions (2.4 × 1.6 cm)
		fire(svgEl, 'pointermove', { clientX: 2 * nwPos[0] - cx, clientY: 2 * nwPos[1] - cy });
		fire(svgEl, 'pointerup', {});
		await sleep(10);
		expect(nodeById('rc').widthCm).toBe(2.4);
		expect(nodeById('rc').heightCm).toBe(1.6);
		expect(nodeById('rc').scaleX).toBeUndefined(); // dimensions replace scale — stroke width stays fixed
		expect(nodeById('rc').scaleY).toBeUndefined();
		// the g-swap must leave exactly ONE node g; the label keeps its font size
		expect(nodeGs('rc').length).toBe(1);
		expect(fontPxOf(labelOf('rc'))).toBe('11px');
		expect(String(labelOf('rc').getAttribute('transform') || '')).not.toContain('scale(');

		// --- 2) the swapped g still selects and drags --------------------------
		lastDown = { id: '', t: 0 };
		await sleep(520); // keep clear of the 450 ms double-press label-edit window
		const ctr1 = boxCentre();
		fire(nodeG('rc'), 'pointerdown', { clientX: ctr1[0], clientY: ctr1[1] });
		fire(svgEl, 'pointermove', { clientX: ctr1[0] + 45 * zoom, clientY: ctr1[1] }); // +1 cm
		fire(svgEl, 'pointerup', {});
		await sleep(10);
		expect(nodeById('rc').x).toBe(3);
		// undo the move, then undo the resize
		docKeyDown({ key: 'z', ctrlKey: true });
		await sleep(10);
		expect(nodeById('rc').x).toBe(2);
		docKeyDown({ key: 'z', ctrlKey: true });
		await sleep(10);
		expect(nodeById('rc').widthCm).toBeUndefined(); // undo restores the default size
		expect(nodeById('rc').heightCm).toBeUndefined();

		// --- 3) z-order → undo → redo ------------------------------------------
		await sleep(520); // clear of the double-press label-edit window
		lastDown = { id: '', t: 0 };
		await sel('rc');
		fire(registry['canvas'] as El, 'contextmenu', { clientX: 400, clientY: 300 });
		await sleep(10);
		const menu = registry['ctxMenu'] as El;
		const bring = menu.children.find((c: El) => c.textContent === 'Bring to front');
		expect(bring).toBeTruthy();
		fire(bring, 'click', {});
		await sleep(10);
		expect(model().nodes.some((n: any) => typeof n.z === 'number')).toBe(true);
		docKeyDown({ key: 'z', ctrlKey: true });
		await sleep(10);
		expect(model().nodes.some((n: any) => typeof n.z === 'number')).toBe(false);
		docKeyDown({ key: 'y', ctrlKey: true });
		await sleep(10);
		expect(model().nodes.some((n: any) => typeof n.z === 'number')).toBe(true);

		// --- 4) export emits in the SAME global order the canvas draws ---------
		const m = model();
		const toks = drawOrderTokens(m.nodes, m.edges);
		const src = generateTikz(m);
		const marker = (t: any): string => t.kind === 'edge'
			? `(${m.edges[t.index].from}) -- (${m.edges[t.index].to})`
			: ` (${m.nodes[t.index].id}) at (0,0)`;
		const positions = toks.map((t) => src.indexOf(marker(t)));
		expect(positions.every((p) => p >= 0)).toBe(true);
		for (let i = 1; i < positions.length; i++) expect(positions[i]).toBeGreaterThan(positions[i - 1]);

		// --- 5) Inspector numeric font size (input event → live repaint) ------
		await sleep(520);
		lastDown = { id: '', t: 0 };
		await sel('rc');
		const sizeInp = registry['inspSize'] as El;
		expect(sizeInp, 'inspSize input').toBeTruthy();
		sizeInp.value = '17';
		fire(sizeInp, 'input', {});
		await sleep(10);
		expect(nodeById('rc').fontSize).toBe(17);
		expect(fontPxOf(labelOf('rc'))).toBe('22.67px');

		// --- 6) format-row numeric size (change event) -------------------------
		const rowSize = registry['labelSizeDd'] as El;
		rowSize.value = '13';
		fire(rowSize, 'change', {});
		await sleep(10);
		expect(nodeById('rc').fontSize).toBe(13);

		// --- 7) text box minW change re-wraps the tspans live ------------------
		lastDown = { id: '', t: 0 };
		await sel('tx');
		const tspans = (): number => (labelOf('tx').children || []).filter((c: El) => c.tagName === 'TSPAN').length;
		const wide = tspans();
		const minW = registry['inspMinW'] as El;
		expect(minW, 'inspMinW input').toBeTruthy();
		minW.value = '8';
		fire(minW, 'input', {});
		await sleep(10);
		expect(nodeById('tx').minW).toBe(8);
		expect(tspans()).toBeGreaterThan(wide); // narrower box → more wrapped lines
	});
});
