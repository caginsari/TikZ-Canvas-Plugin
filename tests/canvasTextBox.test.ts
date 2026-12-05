import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';
type El = any;

(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }
function openEditor(): El | undefined {
	return (registry['canvasWrap'] as El).children.find((c: El) => c._classes.has('label-input'));
}
function lastNode(): any {
	const m = exportedModel();
	return m.nodes[m.nodes.length - 1];
}

// Text boxes: multi-line editing (textarea, Enter = newline, Ctrl+Enter
// applies) + word wrap inside the Inspector's wrapping width (minW → TikZ
// `text width=`), with a dashed frame and content-fitted extents.

describe('text box: multi-line editing', () => {
	it('placing a text box opens a TEXTAREA; plain Enter keeps it open, Ctrl+Enter commits', async () => {
		await bootView();
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 70, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});

		const ed = openEditor();
		expect(ed).toBeTruthy();
		expect(ed.tagName).toBe('TEXTAREA'); // multi-line editor for text boxes

		fire(ed as El, 'keydown', { key: 'Enter' }); // plain Enter = newline → stays open
		expect(openEditor()).toBeTruthy();

		(ed as El).value = 'first\nsecond';
		fire(ed as El, 'keydown', { key: 'Enter', ctrlKey: true }); // Ctrl+Enter applies
		expect(openEditor()).toBeFalsy();
		expect(lastNode().label).toBe('first\nsecond');
	});

	it('other node labels keep the single-line input (Enter applies)', async () => {
		await bootView();
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'router' } });
		const id = lastNode().id;
		const layer = svgEl.children[1].children[1];
		const g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'dblclick', {});
		const ed = openEditor();
		expect(ed).toBeTruthy();
		expect(ed.tagName).toBe('INPUT');
		fire(ed as El, 'keydown', { key: 'Enter' });
		expect(openEditor()).toBeFalsy(); // single-line: Enter applies immediately
	});

	it('Escape cancels the text-box editor without committing', async () => {
		await bootView();
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 71, clientX: 400, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = openEditor() as El;
		ed.value = 'discarded';
		fire(ed, 'keydown', { key: 'Escape' });
		expect(openEditor()).toBeFalsy();
		expect(lastNode().label || '').toBe(''); // not committed
	});
});

describe('text box: wrapping inside the box width', () => {
	it('wraps the label into tspans and draws the dashed frame when minW is set', async () => {
		await bootView();
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 72, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = openEditor() as El;
		ed.value = 'alpha beta gamma delta epsilon zeta eta theta iota';
		fire(ed, 'keydown', { key: 'Enter', ctrlKey: true });

		// select the box and set a 20 mm wrapping width via the Inspector
		const id = lastNode().id;
		const layer = svgEl.children[1].children[1];
		let g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'pointerdown', { button: 0, pointerId: 73, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const minW = registry['inspMinW'] as El;
		expect(minW).toBeTruthy();
		minW.value = '20';
		fire(minW, 'input', {});
		fire(minW, 'change', {}); // change triggers the full render (wrap rebuild)

		expect(lastNode().minW).toBe(20);
		g = layer.children.find((c: El) => c.dataset.id === id);
		const tEl = g.children.find((c: El) => c.tagName === 'TEXT');
		const tspans = tEl.children.filter((c: El) => c.tagName === 'TSPAN');
		expect(tspans.length).toBeGreaterThan(1); // wrapped into several lines
		expect(g.children.some((c: El) => c._classes.has('glyph-textbox'))).toBe(true); // dashed frame

		// every rendered line fits the 20 mm box (90 px at 4.5 px/mm, approx metrics)
		const widths = tspans.map((s: El) => (s.textContent || '').length * 11 * 0.55);
		widths.forEach((w) => expect(w).toBeLessThanOrEqual(20 * 4.5 + 11 * 0.55)); // + one word slack
	});

	it('hard line breaks render as separate tspans even without a box width', async () => {
		await bootView();
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 74, clientX: 500, clientY: 500 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = openEditor() as El;
		ed.value = 'line one\nline two';
		fire(ed, 'keydown', { key: 'Enter', ctrlKey: true });

		const id = lastNode().id;
		const layer = svgEl.children[1].children[1];
		const g = layer.children.find((c: El) => c.dataset.id === id);
		const tEl = g.children.find((c: El) => c.tagName === 'TEXT');
		const tspans = tEl.children.filter((c: El) => c.tagName === 'TSPAN');
		expect(tspans).toHaveLength(2);
		expect(tspans[0].textContent).toBe('line one');
		expect(tspans[1].textContent).toBe('line two');
	});
});
