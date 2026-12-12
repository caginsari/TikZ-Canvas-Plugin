import { describe, it, expect } from 'vitest';
import { bootView, registry, svgEl } from './canvasHarness';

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


// v0.3.11: the canvas resolves an image node whose stored id no longer exists
// (library re-imported elsewhere) via the content hash carried on the node.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="10" height="20"/></svg>';

describe('icon hash fallback in the canvas (v0.3.11)', () => {
	it('renders the artwork when only the hash matches', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = {
			figures: [{
				label: 'Fig 1', hadModel: true,
				model: { nodes: [{ id: 'n0', type: 'image', x: 0, y: 0, label: 'FW', imageId: 'stale-id', imageHash: 'H1' }], edges: [] },
			}],
			libraries: [{ id: 'libA', name: 'A', items: [{ id: 'itemX', label: 'X', src: SVG, hash: 'H1' }] }],
			initialTab: 0, isNew: false, hadModel: true,
		};
		await bootView();
		const g = nodeGroup('n0');
		expect(g).toBeTruthy();
		const hasImage = g.children.some((c: El) => String(c.tagName).toUpperCase() === 'IMAGE');
		expect(hasImage, 'node group should carry an <image> for the hash-resolved item').toBe(true);
	});
});
