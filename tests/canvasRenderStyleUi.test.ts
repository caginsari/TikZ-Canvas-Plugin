import { describe, it, expect } from 'vitest';
import { bootView, fire, registry } from './canvasHarness';

type El = any;

// v0.8.1: the rendering-style switch (colour vs old B&W look) moved out of
// Tools → Options into File ▸ Canvas settings… ▸ Export settings. The plugin
// setting stays as the hidden store; the dialog edits it via setRenderStyle.
const w: any = (globalThis as any).window;
// Boot WITHOUT a webviewApi (like every other view test): the inline
// __TIKZ_INIT__ carries the stored style and bootStart runs synchronously.
w.__TIKZ_INIT__ = { model: { nodes: [], edges: [] }, isNew: true, hadModel: false, renderStyle: 'bw' };
const captured: any[] = [];

describe('rendering style lives in File ▸ Canvas settings ▸ Export settings', () => {
	it('radios reflect the stored style and notify the plugin on change', async () => {
		await bootView();
		// Install the message sink AFTER boot: postPluginMessage reads
		// window.webviewApi lazily, so radio changes now reach `captured`.
		w.webviewApi = { postMessage: (m: any) => { captured.push(m); return Promise.resolve(); } };
		fire(registry['menuFile'] as El, 'click', {});
		const entries = (registry['menuLayer'] as El).children.filter((c: El) => c._classes.has('menu-entry'));
		const entry = entries.find((e: El) => String(e.textContent).indexOf('Canvas settings') !== -1);
		expect(entry).toBeTruthy();
		fire(entry!, 'click', {});

		const dlg = registry['canvasSettings'] as El;
		expect(dlg.hidden).toBe(false);
		// Stored style was bw → the B&W radio is pre-checked.
		expect((registry['setRenderBw'] as El).checked).toBe(true);
		expect((registry['setRenderColor'] as El).checked).toBe(false);

		const rc = registry['setRenderColor'] as El;
		const rb0 = registry['setRenderBw'] as El;
		rc.checked = true; rb0.checked = false; // fake DOM has no radio exclusivity
		fire(rc, 'change', {});
		expect(captured.some((m) => m.type === 'tikzCanvas:setRenderStyle' && m.mode === 'color')).toBe(true);

		const rb = registry['setRenderBw'] as El;
		rb.checked = true; rc.checked = false;
		fire(rb, 'change', {});
		expect(captured.some((m) => m.type === 'tikzCanvas:setRenderStyle' && m.mode === 'bw')).toBe(true);

		fire(registry['settingsCloseBtn'] as El, 'click', {});
		expect(dlg.hidden).toBe(true);
	});
});
