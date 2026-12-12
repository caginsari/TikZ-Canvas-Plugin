import { describe, it, expect } from 'vitest';
import { bootView, svgEl } from './canvasHarness';

type El = any;

function nodeGroup(id: string): El | null {
	// Node groups live inside layer <g>s, not directly under the root svg.
	let found: El | null = null;
	(function walk(n: El): void {
		if (found) return;
		for (const c of n.children || []) {
			if (c.tagName === 'G' && c.dataset && c.dataset.id === id) { found = c; return; }
			walk(c);
		}
	})(svgEl);
	return found;
}


const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="20"/></svg>';

describe('icon hash fallback — miss path (v0.3.11)', () => {
	it('keeps the dashed placeholder when neither id nor hash match', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = {
			figures: [{
				label: 'Fig 1', hadModel: true,
				model: { nodes: [{ id: 'n0', type: 'image', x: 0, y: 0, label: 'FW', imageId: 'stale-id', imageHash: 'OTHER' }], edges: [] },
			}],
			libraries: [{ id: 'libA', name: 'A', items: [{ id: 'itemX', label: 'X', src: SVG, hash: 'H1' }] }],
			initialTab: 0, isNew: false, hadModel: true,
		};
		await bootView();
		const g = nodeGroup('n0');
		expect(g).toBeTruthy();
		const hasImage = g.children.some((c: El) => String(c.tagName).toUpperCase() === 'IMAGE');
		expect(hasImage).toBe(false); // placeholder path, not a broken <image>
	});
});
