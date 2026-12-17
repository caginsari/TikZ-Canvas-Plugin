import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, pickColor, registry, svgEl, toolbarBtns } from './canvasHarness';
type El = any;
(globalThis as any).window.__TIKZ_INIT__ = { isNew: true, hadModel: false, model: { nodes: [], edges: [] } };

function nodeG(id: string): El {
	return svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes').children.find((c: El) => c.dataset.id === id);
}
function bodyOf(g: El): El {
	return g.children.find((c: El) => String(c.getAttribute('class') || '').indexOf('glyph-body') !== -1);
}
function select(id: string, pointerId: number): void {
	const g = nodeG(id);
	fire(g as El, 'pointerdown', { button: 0, pointerId, clientX: 300, clientY: 300 });
	fire(registry['canvas'] as El, 'pointerup', {});
}

describe('style wiring: fill / stroke / line width / background / text colour', () => {
	it('fill + stroke + line width paint the body and reach the model', async () => {
		await bootView();
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'rect' } });
		const id = exportedModel().nodes[0].id;
		select(id, 200);
		const fill = registry['fillColorInput'] as El;
		fill.value = '#ff0000';
		fire(fill, 'change', {});
		const stroke = registry['strokeColorInput'] as El;
		stroke.value = '#00ff00';
		fire(stroke, 'change', {});
		const lw = registry['strokeWidthDd'] as El;
		lw.value = '3';
		fire(lw, 'change', {});
		const n = exportedModel().nodes.find((x: El) => x.id === id);
		expect(n.fillColor).toBe('#ff0000');
		expect(n.strokeColor).toBe('#00ff00');
		expect(n.lineWidth).toBe(3);
		const body = bodyOf(nodeG(id));
		expect(body.style.fill).toBe('#ff0000');       // inline style beats the .glyph-* CSS
		expect(body.style.stroke).toBe('#00ff00');
		expect(body.style.strokeWidth).toBe('3');
	});

	it('canvas background is model-level and paints the svg root', async () => {
		await bootView();
		const bg = registry['bgColorInput'] as El;
		bg.value = '#223344';
		fire(bg, 'change', {});
		expect(exportedModel().background).toBe('#223344');
		expect(svgEl.style.background).toBe('#223344');
	});

	it('text colour now paints the canvas label (was stuck white)', async () => {
		await bootView();
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'router' } });
		// The LAST node — the model persists across tests in this file and nodes[0]
		// is a stale rect whose press would hit the double-press rename window.
		const all = exportedModel().nodes;
		const id = all[all.length - 1].id;
		select(id, 201);
		pickColor('fmtTextColorBtn', 'red');
		const tEl = nodeG(id).children.find((c: El) => String(c.tagName).toUpperCase() === 'TEXT');
		expect(tEl.style.fill).toBe('#e05252'); // SWATCH_CSS.red — inline style beats .node-label fill
	});

	it('text-box fill paints the dashed frame and reaches the model', async () => {
		await bootView();
		const tb = toolbarBtns.find((b: El) => b.dataset.tool === 'text');
		fire(tb as El, 'click', {});
		fire(registry['canvas'] as El, 'pointerdown', { button: 0, pointerId: 210, clientX: 400, clientY: 400 });
		fire(registry['canvas'] as El, 'pointerup', {});
		// Commit the in-place editor (Ctrl+Enter) so the node is settled.
		const ed = (registry['canvasWrap'] as El).children.find((c: El) => c._classes.has('label-input'));
		if (ed) { ed.value = 'box'; fire(ed, 'keydown', { key: 'Enter', ctrlKey: true }); }
		const all = exportedModel().nodes;
		const id = all[all.length - 1].id;
		select(id, 211);
		const fill = registry['fillColorInput'] as El;
		fill.value = '#ffff00';
		fire(fill, 'change', {});
		expect(exportedModel().nodes.find((x: El) => x.id === id).fillColor).toBe('#ffff00');
		const frame = nodeG(id).children.find((c: El) => String(c.getAttribute('class') || '').indexOf('glyph-textbox') !== -1);
		expect(frame).toBeTruthy();
		expect(frame.style.fill).toBe('#ffff00'); // inline style beats .glyph-textbox CSS
	});

	it('arrow stroke colour paints the fg line and reaches the model', async () => {
		await bootView();
		const tb = toolbarBtns.find((b: El) => b.dataset.tool === 'arrow');
		fire(tb as El, 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 500, clientY: 300 });
		fire(svgEl, 'pointermove', { clientX: 700, clientY: 400 });
		fire(svgEl, 'pointerup', { clientX: 700, clientY: 400 });
		const all = exportedModel().nodes;
		const id = all[all.length - 1].id;
		select(id, 212);
		const stroke = registry['strokeColorInput'] as El;
		stroke.value = '#ff8800';
		fire(stroke, 'change', {});
		expect(exportedModel().nodes.find((x: El) => x.id === id).strokeColor).toBe('#ff8800');
		const fg = nodeG(id).children.find((c: El) => String(c.getAttribute('class') || '').indexOf('glyph-fg') !== -1);
		expect(fg).toBeTruthy();
		expect(fg.style.stroke).toBe('#ff8800');
	});

	it('canvas background default button clears the override', async () => {
		await bootView();
		const bg = registry['bgColorInput'] as El;
		bg.value = '#223344';
		fire(bg, 'change', {});
		expect(exportedModel().background).toBe('#223344');
		fire(registry['bgDefaultBtn'] as El, 'click', {});
		expect(exportedModel().background).toBeUndefined();
		expect(svgEl.style.background).toBe(''); // render() re-applies the cleared value
	});

	it('default library categories collapse on title click', async () => {
		await bootView();
		const titles = registry['libraryWrap'].querySelectorAll('.section-title');
		expect(titles.length).toBeGreaterThan(0);
		const netTitle = titles[0] as El;
		fire(netTitle, 'click', {});
		// Live class state (the stub's getAttribute snapshot doesn't track toggle).
		expect(netTitle.parentNode._classes.has('collapsed')).toBe(true);
		fire(netTitle, 'click', {});
		expect(netTitle.parentNode._classes.has('collapsed')).toBe(false);
	});
});
