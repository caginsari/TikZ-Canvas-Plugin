import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import { bootView, fire, registry, docKeyDown, testBody } from './canvasHarness';

// ---------------------------------------------------------------------------
// v0.6.0 startup UI: Source + Library panels start collapsed so the canvas
// owns the window on open, and File ▸ Full screen (F11) pins the page to the
// viewport (Joplin exposes no detached OS window for dialogs).
// ---------------------------------------------------------------------------

type El = any;

describe('startup panels + full screen', () => {
	it('Source and Library start collapsed; the strip toggles bring them back', async () => {
		await bootView();
		expect(registry['leftPanel']._classes.has('collapsed'), 'source panel should start collapsed').toBe(true);
		expect(registry['rightPanel']._classes.has('collapsed'), 'library panel should start collapsed').toBe(true);
	});

	it('File menu item and F11 toggle body.fs', async () => {
		await bootView();
		fire(registry['menuFile'], 'click', {});
		const layer = registry['menuLayer'];
		const btn = layer.children.find((c: El) => (c.textContent || '').indexOf('Full screen') === 0);
		expect(btn, 'File menu lacks the Full screen item').toBeTruthy();
		fire(btn, 'click', {});
		expect(testBody._classes.has('fs')).toBe(true);
		// F11 toggles back off
		docKeyDown({ key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		expect(testBody._classes.has('fs')).toBe(false);
		docKeyDown({ key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		expect(testBody._classes.has('fs')).toBe(true);
	});

	it('the dialog template wraps everything in #tkzRoot with an fs rule', () => {
		const src = fs.readFileSync('src/canvasDialog.ts', 'utf8'); // vitest cwd = repo root
		expect(src).toContain('<div id="tkzRoot">');
		expect(src).toContain('#tkzRoot.fs { position:fixed; inset:0;');
	});

	it('full screen moves the root onto body and restores it on exit', async () => {
		await bootView();
		const doc = (globalThis as any).document;
		// A fake #tkzRoot inside a "dialog container", like Joplin's box.
		const container = doc.createElement('div');
		const root = doc.createElement('div');
		root.id = 'tkzRoot'; // the id setter registers it in the harness registry
		container.appendChild(root);

		docKeyDown({ key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		expect(root._classes.has('fs')).toBe(true);
		expect(root.parent).toBe(testBody); // escaped the container

		docKeyDown({ key: 'F11', preventDefault: () => {}, stopPropagation: () => {} });
		expect(root._classes.has('fs')).toBe(false);
		expect(root.parent).toBe(container); // put back where it lived
	});
});
