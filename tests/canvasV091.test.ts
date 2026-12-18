// v0.9.1 regression suite for the four user reports:
//  1. a label's size is owned by its font size alone — node scale never touches it;
//  2. font size is a NUMERIC point value (Inspector + format row), emitted as
//     \fontsize{N}{M}\selectfont and recovered as N on parse;
//  3. z-order is ONE global paint order over nodes AND links — send-to-back
//     really sinks a shape behind its links in the DOM, not just in an array;
//  4. legacy tier names keep their exact rendered size (px = pt × 96/72).
import { describe, it, expect } from 'vitest';

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: {
		nodes: [
			{ id: 'rc', type: 'rect', x: 4, y: 3, label: 'RECT1' },
			{ id: 'lg', type: 'rect', x: 4, y: 7, label: 'LEGACY', fontSize: 'large' },
			{ id: 'n1', type: 'router', x: 8, y: 3, label: 'R1' },
		],
		edges: [{ from: 'rc', to: 'n1', label: '' }],
	},
};

import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';
import { generateTikz } from '../src/tikzGen';

type El = any;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
// v0.9.1: nodes and links share ONE merged layer — look it up by id, not slot.
const contentLayer = (): El => svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
function nodeG(id: string): El { return contentLayer().children.find((c: El) => c.dataset && c.dataset.id === id); }
function edgeGs(): El[] { return contentLayer().children.filter((c: El) => c._classes && c._classes.has('edge')); }
function labelOf(id: string): El {
	return nodeG(id).children.find((c: El) => String(c.getAttribute ? c.getAttribute('class') || '' : '').indexOf('node-label') !== -1);
}
// The harness stores attributes, not live CSSStyleDeclaration fields — the view
// paints label size through setAttribute('style', …).
function fontPxOf(lbl: El): string {
	const st = String(lbl.getAttribute ? lbl.getAttribute('style') || '' : '');
	const m = /font-size:([\d.]+)px/.exec(st);
	return m ? m[1] + 'px' : '';
}
// Selection pattern shared with the z-order suite (pointerdown + canvas pointerup,
// spaced out so the 450 ms double-click label editor never fires).
let lastDown = { id: '', t: 0 };
async function sel(id: string): Promise<void> {
	const now = Date.now();
	if (lastDown.id === id && now - lastDown.t < 500) await new Promise((r) => setTimeout(r, 500 - (now - lastDown.t)));
	lastDown = { id: id, t: Date.now() };
	fire(nodeG(id), 'pointerdown', {});
	fire(registry['canvas'], 'pointerup', { clientX: 400, clientY: 300 });
	await flush();
}

describe('v0.9.1 — label size, numeric pt, global z-order', () => {
	it('scale changes the body but never the label; font size is numeric pt', async () => {
		await bootView();
		// Default label size = 8.25pt × 96/72 = 11px; a legacy 'large' tier keeps
		// its historical 13px exactly (9.75pt).
		expect(fontPxOf(labelOf('rc'))).toBe('11px');
		expect(fontPxOf(labelOf('lg'))).toBe('13px');

		// Select the rect and resize it through the Inspector — v0.9.6: shapes edit
		// Width/Height in cm (dimensions replace scale so the stroke width stays fixed).
		await sel('rc');
		expect(registry['inspSX']).toBeFalsy(); // no scale inputs for shapes anymore
		const wIn = registry['inspWidth'] as El;
		expect(wIn, 'Width input').toBeTruthy();
		wIn.value = '2.4';
		fire(wIn, 'input', {});
		await flush();
		expect(exportedModel().nodes[0].widthCm).toBe(2.4);
		// the export sizes the body by dimensions, not by a scope scale
		expect(generateTikz(exportedModel())).toContain('minimum width=2.4cm');
		const lbl = labelOf('rc');
		expect(fontPxOf(lbl)).toBe('11px'); // label size untouched by the body size
		expect(String(lbl.getAttribute('transform') || '')).not.toContain('scale('); // no counter-scale needed
		// the body is drawn at 2.4 cm → 2.4 × 45 = 108 px wide
		const body = nodeG('rc').children.find((c: El) => c._classes && c._classes.has('glyph-body'));
		expect(Number(body.getAttribute('width'))).toBe(108);

		// Numeric pt: 17 → model number, 22.67px on canvas, \fontsize in TikZ.
		const size = registry['inspSize'] as El;
		expect(size.tagName).toBe('INPUT');
		size.value = '17';
		fire(size, 'change', {});
		await flush();
		expect(exportedModel().nodes[0].fontSize).toBe(17);
		expect(fontPxOf(labelOf('rc'))).toBe('22.67px');
		expect(generateTikz(exportedModel())).toContain('\\fontsize{17}{23.8}\\selectfont');
	});

	it('send-to-back sinks the shape behind its link in the DOM order', async () => {
		// legacy order: shapes first, then links — the rect is above its edge
		const before = contentLayer().children.map((c: El) => (c.dataset && c.dataset.id) || 'edge');
		expect(before.indexOf('rc')).toBeLessThan(before.indexOf('edge'));
		await sel('rc');
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		const m = registry['ctxMenu'] as El;
		const b = (m ? m.children.slice() : []).find((c) => c.textContent === 'Send to back');
		expect(b).toBeTruthy();
		fire(b, 'click', {});
		await flush();
		const after = contentLayer().children.map((c: El) => (c.dataset && c.dataset.id) || 'edge');
		expect(after.indexOf('rc')).toBe(0); // pinned to the very back…
		expect(after.indexOf('edge')).toBeGreaterThan(0); // …with the link over it
	});
});
