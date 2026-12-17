import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';

type El = any;

// ---------------------------------------------------------------------------
// Round 11: LaTeX math equations (Insert > Add equations + $$..$$ text labels),
// font family/size controls, view-relative alignment + layer order, and the
// icon-label counter-transform (text dimensions never change on resize).
// ---------------------------------------------------------------------------

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

describe('round 11 (equations, typography, align/order)', () => {
	it('equations, typography, alignment and layer order work end to end', async () => {
		await bootView();

		// --- 1) the equation tool places a $$..$$ text node with the caret inside ---
		const eqBtn = toolbarBtns.find((b: El) => b.dataset.tool === 'equation');
		expect(eqBtn).toBeTruthy();
		fire(eqBtn as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 3, clientX: 480, clientY: 260 });
		const eq1 = exportedModel().nodes[exportedModel().nodes.length - 1];
		expect(eq1.type).toBe('text');
		expect(eq1.label).toBe('$$$$');

		const editor = registry['canvasWrap'].children.find((c: any) => c._classes && c._classes.has('label-input'));
		expect(editor).toBeTruthy();
		expect(editor.value).toBe('$$$$');
		editor.value = '$$\\frac{a}{b}$$';
		fire(editor as El, 'keydown', { key: 'Enter' });
		expect(exportedModel().nodes[exportedModel().nodes.length - 1].label).toBe('$$\\frac{a}{b}$$');

		// the canvas shows the TeX source, styled as math (the note renders real math)
		const eqG = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.find((c: El) => c.dataset.id === eq1.id);
		const labelEl = (function find(n: El): El | null {
			for (const c of n.children) { if (c.tagName === 'TEXT') return c; const r = find(c); if (r) return r; }
			return null;
		})(eqG);
		expect(labelEl).toBeTruthy();
		expect(labelEl._classes.has('node-math')).toBe(true);
		expect(labelEl._text).toBe('\\frac{a}{b}');

		// the tool resets to select once the editor closes (one-shot placement):
		// pressing the equation again selects it instead of placing another —
		// and the equation is DRAGGABLE (press → move → release moves it).
		const countAfterPlace = exportedModel().nodes.length;
		const eqG0 = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.find((c: any) => c.dataset.id === eq1.id);
		fire(eqG0, 'pointerdown', { button: 0, pointerId: 9, clientX: 480, clientY: 260 });
		fire(registry['canvas'] as any, 'pointerup', {});
		expect(exportedModel().nodes.length).toBe(countAfterPlace); // no new node
		expect((registry['stSel'] as any).textContent).toBe('Sel: 1');

		// drag the equation: press → move → release moves it to the drop point.
		// (The pause clears the double-click window: two presses within it open
		// the label editor instead of starting a drag — real drags always have
		// a human-scale gap between the select press and the drag press.)
		await new Promise((r) => setTimeout(r, 500));
		fire(eqG0, 'pointerdown', { button: 0, pointerId: 12, clientX: 480, clientY: 260 });
		fire(registry['canvas'] as any, 'pointermove', { pointerId: 12, clientX: 570, clientY: 305 });
		fire(registry['canvas'] as any, 'pointerup', { pointerId: 12 });
		const dragged = exportedModel().nodes.find((n: any) => n.id === eq1.id);
		// toCm(570,305) with snap: x=(570-600)/45 → -0.75, y=-(305-350)/45 → 1
		expect(dragged.x).toBeCloseTo(-0.75, 2);
		expect(dragged.y).toBeCloseTo(1.0, 2);
		expect(exportedModel().nodes.length).toBe(countAfterPlace); // still no stray node

		// --- 2) Insert > Add equations drives the same tool ---
		const before = exportedModel().nodes.length;
		fire(registry['menuInsert'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		fire(entries[0], 'click', {}); // Add equations
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 4, clientX: 520, clientY: 300 });
		expect(exportedModel().nodes.length).toBe(before + 1);
		expect(exportedModel().nodes[exportedModel().nodes.length - 1].label).toBe('$$$$');
		const eq2 = exportedModel().nodes[exportedModel().nodes.length - 1];

		// --- 3) font family/size via the format row, mirrored in the Inspector ---
		const fontDd = registry['labelFontDd'] as El;
		fontDd.value = 'sffamily';
		fire(fontDd, 'change', {});
		const sizeDd = registry['labelSizeDd'] as El;
		sizeDd.value = '13'; // v0.9.1: numeric pt in the format row
		fire(sizeDd, 'change', {});
		const styled = exportedModel().nodes.find((n: any) => n.id === eq2.id);
		expect(styled.fontFamily).toBe('sffamily');
		expect(styled.fontSize).toBe(13);
		expect((registry['inspFamily'] as El).value).toBe('sffamily'); // Inspector mirrors

		// --- 4) drop two icons, select the first, align + reorder ---
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'router' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 900, clientY: 300, dataTransfer: { getData: () => 'switch' } });
		const routerId = exportedModel().nodes[before].id; // the router is the 3rd node
		const routerIdx = before;
		const routerG = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.find((c: El) => c.dataset.id === routerId);
		if (!routerG) throw new Error('router g missing: ids=' + svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.map((c: El) => c.dataset.id).join(',') + ' modelIds=' + exportedModel().nodes.map((n: any) => n.id).join(','));
		fire(routerG, 'pointerdown', { button: 0, pointerId: 6, clientX: 300, clientY: 300 });

		fire(registry['alignCenterHBtn'] as El, 'click', {});
		const after = exportedModel().nodes.find((n: any) => n.id === routerId);
		// zoom=1, panX=600 -> the visible world x-range is [-600, 600] -> center 0
		expect(after.x).toBeCloseTo(0, 2);
		expect(after.x * 100).toEqual(Math.round(after.x * 100)); // 2-decimal precision

		fire(registry['bringFwdBtn'] as El, 'click', {});
		expect(exportedModel().nodes[routerIdx + 1].id).toBe(routerId); // one step forward
		fire(registry['sendBwdBtn'] as El, 'click', {});
		expect(exportedModel().nodes[routerIdx].id).toBe(routerId); // back again
	});
});
