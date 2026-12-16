// v0.8.4 Graphic Styles — node-side panel tests. Separate FILE on purpose:
// the view module boots once per test file (the IIFE reads __TIKZ_INIT__ at
// first import), so a test needing its own model cannot share a file with
// one already booted on another model.
import { describe, it, expect } from 'vitest';
import { bootView, registry, fire, exportedModel } from './canvasHarness';

type El = any;

function flush(): Promise<void> {
	return new Promise((r) => setTimeout(r, 0));
}

function nodeEl(id: string): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const nodes = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return nodes.children.find((c: El) => c.dataset && c.dataset.id === id);
}

describe('Graphic Styles — element panels (v0.8.4)', () => {
	it('stroke elements get the panel; drawn arrows get tip controls; shapes get patterns too (v0.8.5)', async () => {
		const INIT2 = {
			figures: [{
				label: 'F', hadModel: true,
				model: { nodes: [
					{ id: 'ln', type: 'line', x: 0, y: 0, label: '', pts: [[-1, 0], [1, 0]] },
					{ id: 'ar', type: 'arrow', x: 4, y: 0, label: '', pts: [[-1, 0], [1, 0]] },
					{ id: 'rc', type: 'rect', x: 8, y: 0, label: 'R' },
				], edges: [] },
			}],
			initialTab: 0,
		};
		(globalThis as any).window.__TIKZ_INIT__ = INIT2;
		(globalThis as any).window.webviewApi = { postMessage: async () => ({ ok: true }) };
		await bootView();
		await flush();

		// Line element: pattern + line rows, no arrow styles.
		fire(nodeEl('ln'), 'pointerdown', {});
		await flush();
		let body = registry['inspectorBody']._innerHTML as string;
		expect(body).toContain('Line Properties');
		expect(registry['gsStyle']).toBeTruthy();
		expect(registry['gsStartStyle']).toBeFalsy();

		// Drawn arrow: tip controls appear.
		fire(nodeEl('ar'), 'pointerdown', {});
		await flush();
		expect(registry['gsStartStyle']).toBeTruthy();
		const es = registry['gsEndStyle'] as El;
		es.value = 'bar';
		fire(es, 'change', {});
		await flush();
		const arNode = exportedModel().nodes.find((n: any) => n.id === 'ar');
		expect(arNode.endArrow).toBe('bar');

		// Shape: line rows yes — and v0.8.5 gives shape frames the dash-pattern
		// select too (TikZ styles a node border with `dashed` & friends).
		fire(nodeEl('rc'), 'pointerdown', {});
		await flush();
		body = registry['inspectorBody']._innerHTML as string;
		expect(body).toContain('Line Properties');
		expect(registry['gsStyle']).toBeTruthy();
		expect(registry['gsCorner']).toBeTruthy();
		const stRc = registry['gsStyle'] as El;
		stRc.value = 'dotted';
		fire(stRc, 'change', {});
		await flush();
		expect(exportedModel().nodes.find((n: any) => n.id === 'rc').lineStyle).toBe('dotted');

		// A stroke pattern edit writes the model and re-renders with dashes.
		fire(nodeEl('ln'), 'pointerdown', {});
		await flush();
		const st = registry['gsStyle'] as El;
		st.value = 'dashed';
		fire(st, 'change', {});
		await flush();
		expect(exportedModel().nodes.find((n: any) => n.id === 'ln').lineStyle).toBe('dashed');
	});
});
