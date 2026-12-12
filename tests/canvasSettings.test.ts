import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

type El = any;

// v0.3.14: persisted canvas prefs live in File ▸ Canvas settings… — the v0.3.12
// toolbar toggle button was removed (users found it intrusive) and its label-
// hiding CSS never matched until the tbtn-lb class fix in the same release.
describe('canvas settings dialog (v0.3.14)', () => {
	it('restores stored prefs at boot (icon-only + grid off)', async () => {
		const ls = (globalThis as any).window.localStorage;
		ls.setItem('tikzCanvasIconOnly', '1');
		ls.setItem('tikzCanvasGrid', '0');
		await bootView();

		expect((registry['toolbar'] as El)._classes.has('icon-only')).toBe(true);
		expect((registry['gridBtn'] as El)._classes.has('active')).toBe(false);
	});

	it('File menu opens the dialog; checkboxes reflect state and apply live', async () => {
		const ls = (globalThis as any).window.localStorage;
		fire(registry['menuFile'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		const entry = entries.find((e: El) => String(e.textContent).indexOf('Canvas settings') !== -1);
		expect(entry).toBeTruthy();
		fire(entry!, 'click', {});

		const dlg = registry['canvasSettings'] as El;
		expect(dlg.hidden).toBe(false);
		expect((registry['setIconOnly'] as El).checked).toBe(true);   // restored at boot
		expect((registry['setGrid'] as El).checked).toBe(false);      // restored at boot

		// Turn snapping off through the dialog → button + pref follow.
		const snapCb = registry['setSnap'] as El;
		snapCb.checked = false;
		fire(snapCb, 'change', {});
		expect((registry['snapBtn'] as El)._classes.has('active')).toBe(false);
		expect(ls.getItem('tikzCanvasSnap')).toBe('0');

		// Icon-only off through the dialog → class + pref follow.
		const io = registry['setIconOnly'] as El;
		io.checked = false;
		fire(io, 'change', {});
		expect((registry['toolbar'] as El)._classes.has('icon-only')).toBe(false);
		expect(ls.getItem('tikzCanvasIconOnly')).toBe('0');

		fire(registry['settingsCloseBtn'] as El, 'click', {});
		expect(dlg.hidden).toBe(true);
	});
});
