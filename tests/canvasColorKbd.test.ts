import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

type El = any;

function nodeG(id: string): El | null {
	let found: El | null = null;
	(function walk(n: El): void {
		if (found) return;
		for (const c of n.children || []) {
			if (c.tagName === 'G' && c._classes.has('node') && c.dataset.id === id) { found = c; return; }
			walk(c);
		}
	})(svgEl);
	return found;
}

// v0.3.13: the colour popup is keyboard operable — arrows mark a row,
// Enter/Space picks it, and canvas gestures must not fire behind it.
describe('colour popup keyboard navigation (v0.3.13)', () => {
	it('ArrowDown + Enter applies the marked colour', async () => {
		await bootView();
		fire(registry['canvasWrap'], 'drop', { clientX: 450, clientY: 350, dataTransfer: { getData: () => 'box' } });
		const id = exportedModel().nodes[exportedModel().nodes.length - 1].id;
		const g = nodeG(id);
		fire(g as El, 'pointerdown', { button: 0, pointerId: 7, clientX: 300, clientY: 300 });
		fire(registry['canvas'] as El, 'pointerup', {});

		fire(registry['fmtTextColorBtn'] as El, 'click', {});
		const pop = registry['fmtColorPop'] as El;
		expect(pop.hidden).toBe(false);
		// Initial mark sits on the current colour (Default = row 0).
		expect(pop.children[0]._classes.has('kbd')).toBe(true);

		fire(pop, 'keydown', { key: 'ArrowDown' });
		expect(pop.children[1]._classes.has('kbd')).toBe(true); // red
		expect(pop.children[0]._classes.has('kbd')).toBe(false);
		fire(pop, 'keydown', { key: 'Enter' });

		expect(pop.hidden).toBe(true);
		expect(exportedModel().nodes[exportedModel().nodes.length - 1].textColor).toBe('red');
	});

	it('ArrowUp wraps and Home/End jump to the ends', async () => {
		await bootView();
		fire(registry['fmtTextColorBtn'] as El, 'click', {});
		const pop = registry['fmtColorPop'] as El;
		const last = pop.children.length - 1;
		fire(pop, 'keydown', { key: 'Home' });
		expect(pop.children[0]._classes.has('kbd')).toBe(true);
		fire(pop, 'keydown', { key: 'ArrowUp' }); // wraps from row 0 to the last row
		expect(pop.children[last]._classes.has('kbd')).toBe(true);
		fire(pop, 'keydown', { key: 'End' });
		expect(pop.children[last]._classes.has('kbd')).toBe(true);
	});
});
