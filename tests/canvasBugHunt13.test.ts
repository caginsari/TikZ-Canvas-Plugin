// Bug-hunt cycle 13 (v0.9.3) — imported-icon previews through the REAL IPC
// router, plus probes around the v0.9.1/v0.9.2 surface (z-order DOM, drag-time
// edge swaps). ONE boot per file (the view module caches on import).
import { describe, it, expect } from 'vitest';
import { routeCanvasMessage } from '../src/canvasMessages';
import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

type El = any;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SRC1 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#f00"/></svg>';
const SRC2 = '<svg viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>';
// host SVG with a script + an inline handler — the sanitizer must strip both
const SRC3 = '<svg viewBox="0 0 6 6" onload="alert(1)"><script>alert(2)</script><rect width="6" height="6"/></svg>';

const INIT = {
	isNew: false,
	initialTab: 0,
	renderStyle: 'color',
	figures: [{ label: 'Figure', hadModel: false, model: { nodes: [], edges: [] } }],
	// v0.8.9 metadata-only init: items arrive WITHOUT src
	libraries: [{
		id: 'lib-imp', name: 'Third Party',
		items: [{ id: 'it1', label: 'icon-one' }, { id: 'it2', label: 'icon-two' }, { id: 'it3', label: 'icon-three' }],
	}],
};

describe('bug-hunt cycle 13', () => {
	it('imported previews: inline SVG, budget drain, previews fallback, sanitizer, z DOM, edge swaps', async () => {
		const posted: any[] = [];
		const imagesCalls: string[][] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: (m: any) => {
				posted.push(m);
				return routeCanvasMessage(m, {
					getInit: () => INIT,
					setDialogButtons: async () => { },
					// Previews hop: answers ONLY it3 (simulates a bridge that can't
					// answer the others) — it3 must still land through this leg.
					getPreviewsBatch: async (ids: string[]) => {
						const out: Record<string, string | null> = {};
						for (const id of ids) out[id] = id === 'img:it3' ? SRC3 : null;
						return out;
					},
					// Lazy bytes: first hop answers it1 only (budget cap), the retry
					// answers it2 — it3 never comes back (must stop retrying).
					getLibraryImages: async (ids: string[]) => {
						imagesCalls.push(ids.slice());
						const out: Record<string, string> = {};
						if (ids.indexOf('it1') !== -1) out.it1 = SRC1;
						else if (ids.indexOf('it2') !== -1) out.it2 = SRC2;
						return out;
					},
				});
			},
		};

		await bootView();
		await sleep(120); // let getInit → boot → image hops + preview hop + retries settle

		const wrap = registry['libraryWrap'] as El;
		// imported cards live inside .lib-imported-section > .lib-grid
		const cards: El[] = [];
		(function walk(el: El) {
			for (const c of el.children || []) {
				if (c._classes && c._classes.has('lib-card')) cards.push(c);
				walk(c);
			}
		})(wrap);
		expect(cards.length).toBe(3);
		const boxOf = (card: El): El => card.children.find((c: El) => c._classes && c._classes.has('lib-preview'));

		// it1: landed on the FIRST getLibraryImages hop → inline SVG, never <img>
		const b1 = boxOf(cards[0]);
		expect(b1._innerHTML).toContain('<svg');
		expect(b1._innerHTML).toContain('fill="#f00"');
		expect(b1._innerHTML).not.toContain('<img');

		// it2: only the RETRY (2nd hop) returns it — proves the drain works
		// (v0.9.1 regression: pending flag stayed set → retry was a no-op)
		const b2 = boxOf(cards[1]);
		expect(b2._innerHTML).toContain('<svg');
		expect(b2._innerHTML).toContain('<circle');
		expect(imagesCalls.length).toBeGreaterThanOrEqual(2);
		expect(imagesCalls[1]).toContain('it2');

		// it3: getLibraryImages never answers → previews fallback leg delivers it,
		// sanitized: script + onload stripped, artwork intact
		const b3 = boxOf(cards[2]);
		expect(b3._innerHTML).toContain('<svg');
		expect(b3._innerHTML).toContain('<rect');
		expect(b3._innerHTML).not.toContain('<script');
		expect(b3._innerHTML).not.toContain('onload');
		expect(b3._innerHTML).not.toContain('alert');

		// the unresolvable it3 must NOT be requested forever: two progress hops
		// (it1, it2) reset the stall counter, then 3 zero-progress stalls stop it
		const it3Calls = imagesCalls.filter((ids) => ids.indexOf('it3') !== -1).length;
		expect(it3Calls).toBeLessThanOrEqual(6);

		// ---- probe: z-order then a NEW node → the new node paints on top -------
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 300, clientY: 300, dataTransfer: { getData: () => 'router' } });
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 600, clientY: 300, dataTransfer: { getData: () => 'switch' } });
		await sleep(20);
		const contentLayer = (): El => svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		const n0 = exportedModel().nodes[0].id;
		const g0 = contentLayer().children.find((c: El) => c.dataset && c.dataset.id === n0);
		// select + bring to front (writes dense z on all items)
		fire(g0, 'pointerdown', {});
		fire(registry['canvas'] as El, 'pointerup', { clientX: 300, clientY: 300 });
		await sleep(20);
		fire(registry['canvas'] as El, 'contextmenu', { clientX: 400, clientY: 300 });
		await sleep(10);
		const menu = registry['ctxMenu'] as El;
		const bring = menu.children.find((c: El) => c.textContent === 'Bring to front');
		expect(bring).toBeTruthy();
		fire(bring, 'click', {});
		await sleep(20);
		expect(exportedModel().nodes.some((n: any) => typeof n.z === 'number')).toBe(true);
		// a brand-new node (no z) must draw on top of the z'd items
		fire(registry['canvasWrap'] as El, 'drop', { clientX: 800, clientY: 300, dataTransfer: { getData: () => 'server' } });
		await sleep(20);
		const m = exportedModel();
		const newest = m.nodes[m.nodes.length - 1];
		const kids = contentLayer().children;
		const newestIdx = kids.findIndex((c: El) => c.dataset && c.dataset.id === newest.id);
		expect(newestIdx).toBe(kids.length - 1);

		// ---- probe: drag-time edge swap keeps one edge g at its DOM slot ------
		// connect the two router/switch nodes with a link through the model-free
		// path: select node 0 and nudge it; the edge list may be empty, so the
		// real assertion here is that dragging a node does not duplicate or drop
		// its <g> (swap-in-place).
		const before = contentLayer().children.filter((c: El) => c.dataset && c.dataset.id === newest.id).length;
		expect(before).toBe(1);
		const gNew = kids[newestIdx];
		fire(gNew, 'pointerdown', { clientX: 800, clientY: 300 });
		fire(registry['canvas'] as El, 'pointermove', { clientX: 820, clientY: 320 });
		fire(registry['canvas'] as El, 'pointermove', { clientX: 840, clientY: 330 });
		fire(registry['canvas'] as El, 'pointerup', { clientX: 840, clientY: 330 });
		await sleep(20);
		const after = contentLayer().children.filter((c: El) => c.dataset && c.dataset.id === newest.id).length;
		expect(after).toBe(1);
		expect(exportedModel().nodes[m.nodes.length - 1].x).not.toBe(newest.x);

		delete (globalThis as any).window.webviewApi;
	});
});
