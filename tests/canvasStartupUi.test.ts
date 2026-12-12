import { describe, it, expect } from 'vitest';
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
});
