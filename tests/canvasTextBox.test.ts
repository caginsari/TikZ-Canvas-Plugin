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
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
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
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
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
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		const tEl = g.children.find((c: El) => c.tagName === 'TEXT');
		const tspans = tEl.children.filter((c: El) => c.tagName === 'TSPAN');
		expect(tspans).toHaveLength(2);
		expect(tspans[0].textContent).toBe('line one');
		expect(tspans[1].textContent).toBe('line two');
	});
});

describe('text boxes: drag-resize and live preview (phase 2)', () => {
	// Harness default view: zoom=1, pan=(600,350), 45 px/cm — a node placed at
	// clientX/Y is centred exactly there on screen.

	async function placeBox(label: string, pointerId: number): Promise<string> {
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = (registry['canvasWrap'] as El).children.find((c: El) => c.tagName === 'TEXTAREA');
		expect(ed).toBeTruthy();
		ed.value = label;
		fire(ed, 'keydown', { key: 'Enter', ctrlKey: true });
		const m = exportedModel();
		return m.nodes[m.nodes.length - 1].id;
	}

	function selectNode(id: string, pointerId: number): void {
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'pointerdown', { button: 0, pointerId, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
	}

	function handle(cursor: string): El {
		return (svgEl.children[2] as El).children.find((c: El) => c._classes.has('sel-handle') && c.style.cursor === cursor);
	}

	it('dragging a side handle sets the wrap width (minW), not font scale', async () => {
		await bootView();
		const id = await placeBox('alpha beta gamma delta epsilon zeta eta theta', 90);
		selectNode(id, 91);
		// start from a known narrow box via the Inspector
		const minW = registry['inspMinW'] as El;
		minW.value = '20';
		fire(minW, 'input', {});
		fire(minW, 'change', {});
		expect(exportedModel().nodes.find((n: any) => n.id === id).minW).toBe(20);

		// drag the right-middle handle (first ew-resize) to clientX 500: node
		// centre is at screen x=400 → world px -200, so local dx = +100 px
		// → minW = 2*100/4.5 ≈ 44 mm (snap may shift it a hair).
		const h = handle('ew-resize');
		expect(h).toBeTruthy();
		fire(h as El, 'pointerdown', { button: 0, pointerId: 92 });
		fire(svgEl as El, 'pointermove', { clientX: 500, clientY: 400 });
		fire(svgEl as El, 'pointerup', {});
		const n = exportedModel().nodes.find((x: any) => x.id === id);
		expect(n.minW).toBeGreaterThan(20);
		expect(n.minW).toBeLessThan(60);
		expect(n.scaleX).toBeUndefined(); // dimension resize replaces font stretch
	});

	it('dragging a top handle sets the box height (minH), width untouched', async () => {
		await bootView();
		const id = await placeBox('short note', 93);
		selectNode(id, 94);
		// placement gives every text box the 4:3 default — a y-handle must not
		// touch it, whatever its value.
		const beforeW = exportedModel().nodes.find((x: any) => x.id === id).minW;
		const h = handle('ns-resize'); // first ns-resize = top-middle
		expect(h).toBeTruthy();
		fire(h as El, 'pointerdown', { button: 0, pointerId: 95 });
		fire(svgEl as El, 'pointermove', { clientX: 400, clientY: 200 });
		fire(svgEl as El, 'pointerup', {});
		const n = exportedModel().nodes.find((x: any) => x.id === id);
		expect(n.minH).toBeGreaterThan(40); // dragged ~200 px above the centre
		expect(n.minW).toBe(beforeW);       // a y-handle never touches the width
	});

	it('reflows live on Inspector input — no change/blur needed', async () => {
		await bootView();
		const id = await placeBox('alpha beta gamma delta epsilon zeta eta theta iota kappa', 96);
		selectNode(id, 97);
		const minW = registry['inspMinW'] as El;
		minW.value = '12';
		fire(minW, 'input', {}); // ONLY input — lightRender must repaint the node
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		const tEl = g.children.find((c: El) => c.tagName === 'TEXT');
		const tspans = tEl.children.filter((c: El) => c.tagName === 'TSPAN');
		expect(tspans.length).toBeGreaterThan(1);
	});

	it('minH grows the canvas box (hit area + frame) to the set height', async () => {
		await bootView();
		const id = await placeBox('hi', 98);
		selectNode(id, 99);
		const minH = registry['inspMinH'] as El;
		minH.value = '40';
		fire(minH, 'input', {});
		fire(minH, 'change', {});
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		const hit = g.children.find((c: El) => c._classes.has('glyph-hitbox'));
		expect(hit).toBeTruthy();
		expect(parseFloat(hit.getAttribute('height'))).toBeGreaterThanOrEqual(179); // 40 mm ≈ 180 px
	});

	it('equations keep proportional scale-resize (no minW/minH)', async () => {
		await bootView();
		fire(toolBtn('equation') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 100, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = (registry['canvasWrap'] as El).children.find((c: El) => c.tagName === 'INPUT');
		expect(ed).toBeTruthy(); // equations stay single-line
		ed.value = '$$\\frac{a}{b}$$';
		fire(ed, 'keydown', { key: 'Enter' });
		const id = exportedModel().nodes[exportedModel().nodes.length - 1].id;
		selectNode(id, 101);
		const h = handle('nwse-resize');
		expect(h).toBeTruthy();
		fire(h as El, 'pointerdown', { button: 0, pointerId: 102 });
		fire(svgEl as El, 'pointermove', { clientX: 700, clientY: 200 });
		fire(svgEl as El, 'pointerup', {});
		const n = exportedModel().nodes.find((x: any) => x.id === id);
		expect(n.scaleX).toBeDefined(); // classic proportional stretch
		expect(n.minW).toBeUndefined(); // never box-dimensions for equations
	});
});

describe('text boxes: inline in-place editing (phase 2.3)', () => {
	function textElOf(id: string): El {
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		return g.children.find((c: El) => String(c.tagName).toUpperCase() === 'TEXT');
	}
	function openEd(): El {
		return (registry['canvasWrap'] as El).children.find((c: El) => c._classes.has('label-input'));
	}
	function place(pid: number): string {
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: pid, clientX: 400, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = openEd();
		expect(ed).toBeTruthy();
		return exportedModel().nodes[exportedModel().nodes.length - 1].id;
	}

	it('placement opens a popup; double-click edits in place over the box', async () => {
		await bootView();
		const id = place(110);
		const ed = openEd() as El;
		expect(ed.tagName).toBe('TEXTAREA');
		expect(ed._classes.has('inline-edit')).toBe(false); // placement stays a popup — the box remains grabbable
		ed.value = 'in place notes';
		fire(ed, 'keydown', { key: 'Enter', ctrlKey: true });
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'dblclick', {});
		const ed2 = openEd() as El;
		expect(ed2._classes.has('inline-edit')).toBe(true);
		expect(ed2.style.left).toBeTruthy(); // positioned over the box
		expect(textElOf(id).getAttribute('visibility')).toBe('hidden'); // canvas copy yields to the editor
	});

	it('committing and cancelling both restore the canvas label', async () => {
		await bootView();
		const id = place(111);
		const ed = openEd() as El;
		ed.value = 'hello world';
		fire(ed, 'keydown', { key: 'Enter', ctrlKey: true });
		expect(textElOf(id).getAttribute('visibility')).not.toBe('hidden');
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'dblclick', {});
		expect(textElOf(id).getAttribute('visibility')).toBe('hidden');
		const ed2 = openEd() as El;
		ed2.value = 'changed';
		fire(ed2, 'keydown', { key: 'Escape' });
		expect(exportedModel().nodes.find((n: any) => n.id === id).label).toBe('hello world');
		expect(textElOf(id).getAttribute('visibility')).not.toBe('hidden'); // cancel restores too
	});

	it('equations keep the popup single-line input (never inline)', async () => {
		await bootView();
		fire(toolBtn('equation') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 112, clientX: 400, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = openEd() as El;
		expect(ed.tagName).toBe('INPUT');
		expect(ed._classes.has('inline-edit')).toBe(false);
		ed.value = '$$x$$';
		fire(ed, 'keydown', { key: 'Enter' });
		const id = exportedModel().nodes[exportedModel().nodes.length - 1].id;
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const g = layer.children.find((c: El) => c.dataset.id === id);
		fire(g as El, 'dblclick', {});
		const ed2 = openEd() as El;
		expect(ed2.tagName).toBe('INPUT');
		expect(ed2._classes.has('inline-edit')).toBe(false);
	});

	it('auto-grows the textarea height while typing', async () => {
		await bootView();
		place(113);
		const ed = openEd() as El;
		(ed as any).scrollHeight = 120; // stub layout metric
		fire(ed, 'input', {});
		expect(String(ed.style.height)).toContain('px');
	});
});

describe('text boxes: alignment + move regressions', () => {
	// The harness DOM persists across tests in this file — earlier tests can
	// leave an editor open, so always work against the NEWEST one and start
	// from a clean slate.
	function editors(): El[] {
		return (registry['canvasWrap'] as El).children.filter((c: El) => c._classes.has('label-input'));
	}
	function openEd(): El | undefined { const e = editors(); return e[e.length - 1]; }
	function closeAllEditors(): void {
		while (editors().length) fire(editors()[editors().length - 1] as El, 'keydown', { key: 'Escape' });
	}
	function place(pid: number, label?: string): string {
		closeAllEditors();
		fire(toolBtn('text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: pid, clientX: 400, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const ed = openEd() as El;
		if (label !== undefined) { ed.value = label; fire(ed, 'keydown', { key: 'Enter', ctrlKey: true }); }
		return exportedModel().nodes[exportedModel().nodes.length - 1].id;
	}
	function nodeG(id: string): El {
		return svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.find((c: El) => c.dataset.id === id);
	}

	it('the in-place editor matches the box exactly (width, centred label)', async () => {
		await bootView();
		const id = place(120, 'alpha beta gamma delta');
		// narrow the box via the Inspector, then edit in place
		fire(nodeG(id) as El, 'pointerdown', { button: 0, pointerId: 121, clientX: 400, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		const minW = registry['inspMinW'] as El;
		minW.value = '20';
		fire(minW, 'input', {});
		fire(minW, 'change', {});
		fire(nodeG(id) as El, 'dblclick', {});
		const ed = openEd() as El;
		expect(ed._classes.has('inline-edit')).toBe(true);
		expect(ed.style.width).toBe('90px'); // 20 mm = 90 px at zoom 1 — exactly the canvas box
		// the canvas label block is concentric with the frame (no +4 fudge)
		const tEl = nodeG(id).children.find((c: El) => String(c.tagName).toUpperCase() === 'TEXT');
		expect(tEl.getAttribute('y')).toBe('0');
	});

	it('the box can be moved after committing the editor', async () => {
		await bootView();
		const id = place(122, 'move me');
		const before = exportedModel().nodes.find((n: any) => n.id === id).x;
		fire(nodeG(id) as El, 'pointerdown', { button: 0, pointerId: 123, clientX: 400, clientY: 300 });
		fire(svgEl as El, 'pointermove', { clientX: 500, clientY: 300 });
		fire(svgEl as El, 'pointerup', {});
		const after = exportedModel().nodes.find((n: any) => n.id === id).x;
		expect(after).toBeGreaterThan(before); // +100 px ≈ +2.2 cm to the right
	});

	it('Alt+drag inside the in-place editor moves the box', async () => {
		await bootView();
		const id = place(130, 'drag me'); // popup commit
		fire(nodeG(id) as El, 'dblclick', {});
		const ed2 = openEd() as El;
		expect(ed2._classes.has('inline-edit')).toBe(true);
		const before = exportedModel().nodes.find((n: any) => n.id === id).x;
		fire(ed2 as El, 'pointerdown', { button: 0, altKey: true, pointerId: 131 });
		fire(svgEl as El, 'pointermove', { clientX: 550, clientY: 300 });
		fire(svgEl as El, 'pointerup', {});
		const after = exportedModel().nodes.find((n: any) => n.id === id).x;
		expect(after).toBeGreaterThan(before); // the handoff moved the node
		expect(openEd()).toBeFalsy();          // editor committed + closed by the handoff
	});

	it('a press outside an open inline editor commits and closes it', async () => {
		await bootView();
		const id = place(124, 'sticky?');
		fire(nodeG(id) as El, 'dblclick', {});
		expect(openEd()).toBeTruthy();
		fire(registry['canvasWrap'] as El, 'pointerdown', { button: 0, pointerId: 125 }); // capture-phase closer
		expect(openEd()).toBeFalsy(); // no longer covering the box → it can be dragged
	});
});

describe('text boxes: 4:3 default placement box', () => {
	function place(pid: number, math?: boolean): string {
		fire(toolBtn(math ? 'equation' : 'text') as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: pid, clientX: 400, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});
		return exportedModel().nodes[exportedModel().nodes.length - 1].id;
	}
	function nodeOf(id: string): any { return exportedModel().nodes.find((n: any) => n.id === id); }

	it('a placed text box starts at the 4:3 default (40×30 mm)', async () => {
		await bootView();
		const n = nodeOf(place(140));
		expect(n.minW).toBe(40);
		expect(n.minH).toBe(30);
	});

	it('equation placement keeps content-driven sizing (no default box)', async () => {
		await bootView();
		const n = nodeOf(place(141, true));
		expect(n.minW).toBeUndefined();
		expect(n.minH).toBeUndefined();
	});

	it('pasted multi-line text wraps inside the default box and keeps ≥ 4:3', async () => {
		await bootView();
		const id = place(142);
		const eds = (registry['canvasWrap'] as El).children.filter((c: El) => c._classes.has('label-input'));
		const ed = eds[eds.length - 1] as El; // newest editor (placement popup)
		ed.value = 'one\ntwo\nthree four five six seven eight nine ten eleven twelve';
		fire(ed, 'keydown', { key: 'Enter', ctrlKey: true });
		expect(nodeOf(id).minW).toBe(40); // the default width survives pasting
		const g = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.find((c: El) => c.dataset.id === id);
		const tEl = g.children.find((c: El) => String(c.tagName).toUpperCase() === 'TEXT');
		expect(tEl.children.filter((c: El) => c.tagName === 'TSPAN').length).toBeGreaterThanOrEqual(3);
		const hit = g.children.find((c: El) => c._classes.has('glyph-hitbox'));
		expect(parseFloat(hit.getAttribute('height'))).toBeGreaterThanOrEqual(135); // ≥ 30 mm tall
	});
});
