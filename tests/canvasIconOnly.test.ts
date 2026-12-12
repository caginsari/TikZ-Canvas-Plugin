import { describe, it, expect } from 'vitest';
import { bootView, fire, registry } from './canvasHarness';

type El = any;

// v0.3.12: icon-only toolbar mode — class flip on #toolbar + persisted pref.
describe('icon-only toolbar mode (v0.3.12)', () => {
	it('toggles the icon-only class and remembers the choice', async () => {
		await bootView();
		const tb = registry['toolbar'] as El;
		const btn = registry['iconOnlyBtn'] as El;
		expect(tb._classes.has('icon-only')).toBe(false);

		fire(btn, 'click', {});
		expect(tb._classes.has('icon-only')).toBe(true);
		expect(btn._classes.has('active')).toBe(true);
		expect((globalThis as any).window.localStorage.getItem('tikzCanvasIconOnly')).toBe('1');

		fire(btn, 'click', {});
		expect(tb._classes.has('icon-only')).toBe(false);
		expect(btn._classes.has('active')).toBe(false);
		expect((globalThis as any).window.localStorage.getItem('tikzCanvasIconOnly')).toBe('0');
	});
});
