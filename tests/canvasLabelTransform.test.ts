import { describe, it, expect } from 'vitest';
import { bootView, fire, registry, svgEl } from './canvasHarness';

type El = any;

// ---------------------------------------------------------------------------
// The icon/image label counter-transform: labels ride the node's anchor but
// their glyphs never scale/rotate with the element (matches the TikZ export,
// which keeps transform shape off the label node).
// ---------------------------------------------------------------------------

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: true,
	model: {
		nodes: [
			{ id: 'n0', type: 'router', x: 1, y: 1, label: 'R1', scaleX: 2, scaleY: 2, rotation: 45 },
			{ id: 'n1', type: 'image', x: 3, y: 1, label: 'Icon', imageId: 'x', scaleX: 0.5, rotation: -30 },
		],
		edges: [],
	},
};

describe('icon/image label counter-transform', () => {
	it('labels carry the inverse transform and never scale/rotate', async () => {
		await bootView();
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');

		const routerG = nodeLayer.children.find((c: El) => c.dataset.id === 'n0');
		const routerLabel = (function find(n: El): El | null {
			for (const c of n.children) { if (c.tagName === 'TEXT' && c._classes.has('node-label')) return c; const r = find(c); if (r) return r; }
			return null;
		})(routerG);
		expect(routerLabel).toBeTruthy();
		const tr = routerLabel.getAttribute('transform') || '';
		expect(tr).toContain('scale(0.5,0.5)'); // inverse of the 2x scale
		expect(tr).toContain('rotate(45)');     // inverse of the rotation
		expect(tr).toContain('translate(0,');   // the anchor offset rides along
		expect(routerLabel.getAttribute('y')).toBe('0');

		const imageG = nodeLayer.children.find((c: El) => c.dataset.id === 'n1');
		const imageLabel = (function find(n: El): El | null {
			for (const c of n.children) { if (c.tagName === 'TEXT' && c._classes.has('node-label')) return c; const r = find(c); if (r) return r; }
			return null;
		})(imageG);
		expect(imageLabel).toBeTruthy();
		const tr2 = imageLabel.getAttribute('transform') || '';
		expect(tr2).toContain('scale(2,1)');    // inverse of scaleX 0.5 (scaleY 1 stays 1)
		expect(tr2).toContain('rotate(-30)');   // inverse of the rotation
	});
});
