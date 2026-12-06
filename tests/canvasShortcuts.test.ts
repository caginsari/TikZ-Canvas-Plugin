import { describe, it, expect } from 'vitest';
import { bootView, docKeyDown, fire, registry, svgEl } from './canvasHarness';

type El = any;

// v0.3.10: single-key tool activation + shortcut hints in tooltips.
describe('tool keyboard shortcuts (v0.3.10)', () => {
	it('plain letters switch tools; the crosshair cursor follows', async () => {
		await bootView();
		docKeyDown({ key: 'a' });
		expect(svgEl._classes.has('crosshair')).toBe(true); // arrow tool active
		docKeyDown({ key: 'v' });
		expect(svgEl._classes.has('crosshair')).toBe(false);
		docKeyDown({ key: 'l' });
		expect(svgEl._classes.has('crosshair')).toBe(true);
		docKeyDown({ key: 'x' }); // delete tool is also a crosshair mode
		expect(svgEl._classes.has('crosshair')).toBe(true);
		docKeyDown({ key: 'Escape' });
		expect(svgEl._classes.has('crosshair')).toBe(false);
	});

	it('modified keys and typing in fields never trigger tools', async () => {
		await bootView();
		docKeyDown({ key: 'a', ctrlKey: true }); // Ctrl+A = select-all, not arrow tool
		expect(svgEl._classes.has('crosshair')).toBe(false);
		docKeyDown({ key: 'l', metaKey: true });
		expect(svgEl._classes.has('crosshair')).toBe(false);
		docKeyDown({ key: 't', target: { tagName: 'INPUT' } }); // typing in a field
		expect(svgEl._classes.has('crosshair')).toBe(false);
	});

	it('every tool button advertises its shortcut in the tooltip', async () => {
		await bootView();
		const btns = (registry['toolButtons'] as El) ? [] : null; // toolbar built dynamically
		const bar = registry['figureTabs'];
		expect(bar).toBeTruthy();
		// Tool buttons live under #toolButtons in the real dialog; the harness
		// registers them by id tool-<id>.
		for (const [id, key] of [['select', 'V'], ['equation', 'M'], ['edge', 'N'], ['edgeDashed', 'B'],
			['line', 'L'], ['arrow', 'A'], ['curve', 'C'], ['text', 'T'], ['delete', 'X']] as Array<[string, string]>) {
			const b = registry['tool-' + id] as El;
			expect(b, 'button tool-' + id).toBeTruthy();
			expect(String(b.title)).toContain('· ' + key);
		}
	});
});
