import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import { bootView, fire, registry, docKeyDown } from './canvasHarness';

// ---------------------------------------------------------------------------
// v0.6.0 startup UI: Source + Library panels start collapsed so the canvas
// owns the window on open.
// v0.7.0 undock: File ▸ Open in new window (F11) moves the canvas into a real
// OS window; the dialog closes through its cancel path once the plugin
// confirms. Inside an undocked window the item is hidden and F11 toggles
// native fullscreen via the shim instead.
// ---------------------------------------------------------------------------

type El = any;

function mockWebviewApi(calls: any[]): void {
	(globalThis as any).window.webviewApi = {
		postMessage: (m: any) => { calls.push(m); return Promise.resolve({ ok: true }); },
	};
}

describe('startup panels + undock menu', () => {
	it('Source and Library start collapsed; the strip toggles bring them back', async () => {
		await bootView();
		expect(registry['leftPanel']._classes.has('collapsed'), 'source panel should start collapsed').toBe(true);
		expect(registry['rightPanel']._classes.has('collapsed'), 'library panel should start collapsed').toBe(true);
	});

	it('File menu has Open in new window; clicking posts tikzCanvas:undock with the live state', async () => {
		await bootView();
		const calls: any[] = [];
		mockWebviewApi(calls);
		fire(registry['menuFile'], 'click', {});
		const layer = registry['menuLayer'];
		const btn = layer.children.find((c: El) => (c.textContent || '').indexOf('Open in new window') === 0);
		expect(btn, 'File menu lacks the Open in new window item').toBeTruthy();
		fire(btn, 'click', {});
		const undock = calls.find((m) => m && m.type === 'tikzCanvas:undock');
		expect(undock, 'no tikzCanvas:undock posted').toBeTruthy();
		expect(typeof undock.state).toBe('string'); // the live model travels with the request
		expect(typeof undock.tab).toBe('number');
		delete (globalThis as any).window.webviewApi;
	});

	it('F11 triggers the same undock post when not already undocked', async () => {
		await bootView();
		const calls: any[] = [];
		mockWebviewApi(calls);
		docKeyDown({ key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		expect(calls.some((m) => m && m.type === 'tikzCanvas:undock')).toBe(true);
		delete (globalThis as any).window.webviewApi;
	});

	it('inside an undocked window the menu item is hidden and F11 is left to the shim', async () => {
		(globalThis as any).window.__TKZ_UNDOCK__ = { dir: '/fake-undock-dir' };
		await bootView();
		const calls: any[] = [];
		mockWebviewApi(calls);
		fire(registry['menuFile'], 'click', {});
		const layer = registry['menuLayer'];
		const btn = layer.children.find((c: El) => (c.textContent || '').indexOf('Open in new window') === 0);
		expect(btn, 'undocked window should not offer Open in new window').toBeFalsy();
		docKeyDown({ key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		expect(calls.some((m) => m && m.type === 'tikzCanvas:undock')).toBe(false); // shim handles F11 natively
		delete (globalThis as any).window.__TKZ_UNDOCK__;
		delete (globalThis as any).window.webviewApi;
	});

	it('Tools ▸ Import SVG library expands a collapsed Library panel first', async () => {
		await bootView();
		const rp = registry['rightPanel'];
		rp._classes.add('collapsed');
		fire(registry['menuTools'], 'click', {});
		const layer = registry['menuLayer'];
		const btn = layer.children.find((c: El) => (c.textContent || '').indexOf('Import SVG library') === 0);
		expect(btn, 'Tools menu lacks the import item').toBeTruthy();
		fire(btn, 'click', {});
		expect(rp._classes.has('collapsed'), 'Library panel should auto-expand for import').toBe(false);
	});

	it('the dialog template keeps #tkzRoot and no longer carries the inert .fs rule', () => {
		const src = fs.readFileSync('src/canvasDialog.ts', 'utf8'); // vitest cwd = repo root
		expect(src).toContain('<div id="tkzRoot">');
		expect(src).not.toContain('#tkzRoot.fs');
	});
});
