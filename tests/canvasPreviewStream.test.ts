import { describe, it, expect } from 'vitest';
import { routeCanvasMessage } from '../src/canvasMessages';
import { buildHtml } from '../src/canvasDialog';
import { bootView, testBody } from './canvasHarness';

type El = any;

(globalThis as any).window.__TIKZ_INIT__ = {
	isNew: true,
	hadModel: false,
	model: { nodes: [], edges: [] },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// §4.2 — the Linux "first load ~20 s" fix has three legs, each pinned here:
//  1. the shared router answers `tikzCanvas:getPreview` (and degrades cleanly
//     when the dep is absent — e.g. an older peer on the bridge),
//  2. the dialog HTML ships BOTH panels pre-collapsed, so they can never flash
//     open→close when the view boots (the view's JS collapse is only a net),
//  3. the view requests previews ONLY for cards still showing the placeholder
//     and swaps each response into that one card — after first paint.
describe('library preview streaming (§4.2)', () => {
	it('router answers tikzCanvas:getPreview from the dep, and degrades without it', async () => {
		const res = await routeCanvasMessage({ type: 'tikzCanvas:getPreview', id: 'router' }, {
			getInit: () => ({}),
			getPreview: async (id) => '<svg viewBox="0 0 8 8"></svg>' + id,
		});
		expect(res).toEqual({ ok: true, id: 'router', svg: '<svg viewBox="0 0 8 8"></svg>router' });

		const noDep = await routeCanvasMessage({ type: 'tikzCanvas:getPreview', id: 'router' }, { getInit: () => ({}) });
		expect(noDep).toEqual({ ok: false, error: 'preview unavailable' });
	});

	it('buildHtml ships both panels pre-collapsed (no open→close flash)', () => {
		const html = buildHtml('{}', false);
		expect(html).toContain('<div id="leftPanel" class="panel collapsed">');
		expect(html).toContain('<div id="rightPanel" class="panel collapsed">');
	});

	it('v0.8.7: dialog HTML embeds NEITHER previews NOR the init payload; undock embeds init only', () => {
		const dialog = buildHtml('{"figures":[]}', false);
		// No compiled SVG rides along in any card — every preview box is a shimmer.
		const shimmerCards = dialog.match(/<div class="lib-preview"><span class="lib-pending"/g) || [];
		expect(shimmerCards.length).toBeGreaterThanOrEqual(20); // the whole built-in library
		expect(dialog).not.toContain('preview unavailable');
		// The inert-scripts dialog never needs the inline init literal.
		expect(dialog).not.toContain('window.__TIKZ_INIT__={"figures":[]}');
		// The undocked document DOES run scripts: init rides along as fallback.
		const undock = buildHtml('{"figures":[]}', true);
		expect(undock).toContain('window.__TIKZ_INIT__={"figures":[]}');
		expect(undock).toContain('lib-pending'); // previews still stream, never embed
	});

	it('the view requests previews only for placeholder cards and swaps them in', async () => {
		const doc: any = (globalThis as any).document;
		const mkCard = (id: string, cached: boolean): El => {
			const card = doc.createElement('div');
			card.setAttribute('class', 'lib-card');
			card.setAttribute('data-lib', id);
			const prev = doc.createElement('div');
			prev.setAttribute('class', 'lib-preview');
			if (cached) {
				// A cache hit at open time: real SVG already baked into the card.
				const s = doc.createElement('svg');
				s.setAttribute('viewBox', '0 0 8 8');
				prev.appendChild(s);
			} else {
				// v0.8.7: the shipped placeholder is the shimmer box, not lib-noprev.
				const ph = doc.createElement('span');
				ph.setAttribute('class', 'lib-pending');
				prev.appendChild(ph);
			}
			card.appendChild(prev);
			testBody.appendChild(card);
			return card;
		};
		const routerCard = mkCard('router', false); // placeholder → must be fetched
		mkCard('switch', true); // cache hit → must NOT be fetched

		const posted: any[] = [];
		let resolvePreview: ((v: any) => void) | null = null;
		(globalThis as any).window.webviewApi = {
			postMessage: (m: any) => {
				posted.push(m);
				if (m.type === 'tikzCanvas:getInit') return Promise.resolve((globalThis as any).window.__TIKZ_INIT__);
				if (m.type === 'tikzCanvas:getPreview') return new Promise((res) => { resolvePreview = res; });
				return Promise.resolve({ ok: true });
			},
		};
		await bootView();
		await sleep(20); // let the getInit → bootStart chain run

		const reqs = posted.filter((m: any) => m.type === 'tikzCanvas:getPreview');
		expect(reqs.map((m: any) => m.id)).toEqual(['router']); // only the placeholder card
		expect(resolvePreview).toBeTruthy();

		resolvePreview!({ ok: true, id: 'router', svg: '<svg viewBox="0 0 10 10" width="40" height="40"></svg>' });
		await sleep(20); // let the response .then swap the card in

		const prevBox = routerCard.children.find((c: El) => c._classes.has('lib-preview'));
		expect(prevBox).toBeTruthy();
		// centerPreviewInline mirror applied: fixed size stripped, 100% letterbox in.
		expect(prevBox._innerHTML).toContain('viewBox="0 0 10 10"');
		expect(prevBox._innerHTML).toContain('width="100%"');
		expect(prevBox._innerHTML).not.toContain('width="40"');

		delete (globalThis as any).window.webviewApi;
	});
});
