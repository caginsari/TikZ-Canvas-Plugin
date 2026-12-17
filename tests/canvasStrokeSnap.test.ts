// v0.8.0 §P1: stroke-endpoint snapping — while drawing a line/curve/arrow the
// free ends of existing strokes are marked on the canvas and act as snap
// targets, so a second line can start/end exactly at another line's end.
import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';

type El = any;

const PX = 45; // canvasView.PX_PER_CM
// The harness canvas centres an empty model at (600,350) with zoom 1 — the
// same mapping the phase-8b draw-snap tests rely on (client 450,350 ↔ cm −3.25,0).
const PANX = 600, PANY = 350;

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

/** Absolute cm endpoint (y up) of a committed stroke node. */
function absEnd(n: any, which: 'first' | 'last'): [number, number] {
	const p = which === 'first' ? n.pts[0] : n.pts[n.pts.length - 1];
	return [n.x + p[0], n.y + p[1]];
}

function clientOf(cm: [number, number], dx = 0, dy = 0): { clientX: number; clientY: number } {
	return { clientX: PANX + cm[0] * PX + dx, clientY: PANY - cm[1] * PX + dy };
}

function expectPt(a: [number, number], b: [number, number]): void {
	expect(a[0]).toBeCloseTo(b[0], 6);
	expect(a[1]).toBeCloseTo(b[1], 6);
}

function nodeLayerEl(id: string): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const nodes = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
	return nodes.children.find((c: El) => c.dataset && c.dataset.id === id);
}

/** The live draw-preview group (inside the edges layer), or null. The LAST one:
 *  in the fake DOM removeDrawPreview() cannot find elements created via
 *  setAttribute('id'), so a gesture can leave stale groups behind — the newest
 *  preview is always the last child. (Real browsers dedupe correctly.) */
function drawPreview(): El | null {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	// v0.9.1: live draw previews ride the thin preview layer above the content.
	const edges = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'preview');
	const all = edges.children.filter((c: El) => c._attrs && c._attrs.id === 'drawPreview');
	return all.length ? all[all.length - 1] : null;
}

describe('stroke-endpoint snapping (v0.8.0)', () => {
	it('marks snap points while drawing and attaches both ends of a second line', async () => {
		await bootView();

		// First line across the empty canvas.
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 350 });
		fire(svgEl, 'pointermove', { clientX: 675, clientY: 350 });
		// Nothing to snap to yet (no strokes in the model) — preview shows no rings.
		const prev0 = drawPreview();
		expect(prev0).toBeTruthy();
		expect(prev0.children.filter((c: El) => c._classes && c._classes.has('snap-dot')).length).toBe(0);
		fire(svgEl, 'pointerup', { clientX: 675, clientY: 350 });

		const L1 = exportedModel().nodes[0];
		expect(L1.type).toBe('line');
		const endA = absEnd(L1, 'first');
		const endB = absEnd(L1, 'last');

		// Second line: start a few px off L1's last end, release a few px off its
		// first end — both inside the 12 px snap threshold.
		fire(toolBtn('line'), 'click', {});
		const cb = clientOf(endB);
		// Aim offsets stay under the 12 px snap threshold but past the 4 px
		// click-jitter gate so the drag counts as moved.
		fire(svgEl, 'pointerdown', { clientX: cb.clientX + 8, clientY: cb.clientY - 6 });
		// First move clears the 4 px click-jitter gate; the second sits at the
		// aim point so the preview reflects the snapped state there.
		fire(svgEl, 'pointermove', { clientX: cb.clientX + 8, clientY: cb.clientY + 2 });
		fire(svgEl, 'pointermove', { clientX: cb.clientX + 8, clientY: cb.clientY - 6 });

		// Markers: one ring per attachable end (L1 has two), the snapped one filled.
		const prev = drawPreview();
		expect(prev).toBeTruthy();
		const dots = prev!.children.filter((c: El) => c._classes && c._classes.has('snap-dot'));
		expect(dots.length).toBe(2);
		expect(dots.some((d: El) => d._classes.has('snap-dot-active'))).toBe(true);

		const ca = clientOf(endA);
		fire(svgEl, 'pointermove', { clientX: ca.clientX - 6, clientY: ca.clientY + 5 });
		fire(svgEl, 'pointerup', { clientX: ca.clientX - 6, clientY: ca.clientY + 5 });

		const L2 = exportedModel().nodes[1];
		expect(L2.type).toBe('line');
		expectPt(absEnd(L2, 'first'), endB); // started exactly at L1's last end
		expectPt(absEnd(L2, 'last'), endA); // ended exactly at L1's first end
	});

	// NOTE: the view IIFE runs once per test FILE — this second scenario keeps
	// drawing on the same canvas and reads its own strokes by index.
	it('a drag far from any stroke end stays free (no phantom snap)', async () => {
		await bootView();
		const before = exportedModel().nodes.length;
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 600 });
		fire(svgEl, 'pointermove', { clientX: 700, clientY: 620 });
		const prev = drawPreview();
		const active = prev ? prev.children.filter((c: El) => c._classes && c._classes.has('snap-dot-active')) : [];
		expect(active.length).toBe(0); // markers shown (from scenario 1), none active
		fire(svgEl, 'pointerup', { clientX: 700, clientY: 620 });

		// Second free stroke, also well away from every existing end.
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 680 });
		fire(svgEl, 'pointermove', { clientX: 700, clientY: 700 });
		const prev2 = drawPreview();
		const active2 = prev2 ? prev2.children.filter((c: El) => c._classes && c._classes.has('snap-dot-active')) : [];
		expect(active2.length).toBe(0);
		fire(svgEl, 'pointerup', { clientX: 700, clientY: 700 });

		const nodes = exportedModel().nodes;
		const L3 = nodes[before], L4 = nodes[before + 1];
		expect(L3.type).toBe('line');
		// Neither end may coincide with any existing stroke end.
		for (const n of [L3, L4]) {
			for (const w of ['first', 'last'] as const) {
				for (const other of nodes) {
					if (!other.pts || other === n) continue;
					for (const which of ['first', 'last'] as const) {
						const t = absEnd(other, which);
						const e = absEnd(n, w);
						expect(Math.hypot(e[0] - t[0], e[1] - t[1])).toBeGreaterThan(1); // cm
					}
				}
			}
		}
	});

	// v0.8.1: releasing WITHIN the 6 px body-hit radius of a stroke end (but past
	// the click-jitter gate) used to clip onto the stroke's boundary rectangle —
	// the line ended a few px off, on the thin rect edge, reading as "snapped to
	// the middle/side of the line". Endpoint candidates now win: exact attach.
	it('an end released on a stroke endpoint attaches EXACTLY (no boundary clip)', async () => {
		await bootView();
		const L1 = exportedModel().nodes[0]; // scenario 1's horizontal line
		const endB = absEnd(L1, 'last');
		fire(toolBtn('line'), 'click', {});
		// Aim ~5 px off the true end: inside nodeAtWorld's 6 px radius, outside
		// nothing — the old code magnetised to the boundary rect here instead.
		const cb = clientOf(endB, 4, -3);
		// Start well away from every existing end (>12 px) so only the END snaps.
		fire(svgEl, 'pointerdown', { clientX: cb.clientX + 60, clientY: cb.clientY + 90 });
		fire(svgEl, 'pointermove', { clientX: cb.clientX + 8, clientY: cb.clientY + 2 });
		fire(svgEl, 'pointermove', { clientX: cb.clientX, clientY: cb.clientY });
		const prev = drawPreview();
		// ≥1 active marker (L2's ends coincide with L1's, so the same spot can
		// contribute two candidates).
		expect(prev!.children.filter((c: El) => c._classes && c._classes.has('snap-dot-active')).length).toBeGreaterThan(0);
		fire(svgEl, 'pointerup', { clientX: cb.clientX, clientY: cb.clientY });

		const all = exportedModel().nodes;
		const L5 = all[all.length - 1];
		expect(L5.type).toBe('line');
		expectPt(absEnd(L5, 'last'), endB); // EXACT — the clip would miss by ~0.5 cm
	});

	// v0.8.1: straight strokes sample ALONG the segment, so nodeAtWorld hits their
	// body — the Link tool can now drop onto the middle of an existing line (with
	// only the two ends sampled, a mid-line drop missed and cancelled).
	it('the Link tool drops onto the MIDDLE of an existing line (body hit)', async () => {
		await bootView();
		// A fresh line of its own: scenario 1's L1 has a coincident snapped twin
		// (L2), and nodeAtWorld walks topmost-first, so the drop would target L2.
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 250, clientY: 250 });
		fire(svgEl, 'pointermove', { clientX: 550, clientY: 250 });
		fire(svgEl, 'pointerup', { clientX: 550, clientY: 250 });
		const all = exportedModel().nodes;
		const M = all[all.length - 1];
		expect(M.type).toBe('line');

		// A source router well away from every stroke.
		fire(registry['canvasWrap'], 'drop', { clientX: 250, clientY: 520, dataTransfer: { getData: () => 'router' } });
		const nodes = exportedModel().nodes;
		const router = nodes[nodes.length - 1];
		expect(router.type).toBe('router');

		const cm: [number, number] = [(absEnd(M, 'first')[0] + absEnd(M, 'last')[0]) / 2, (absEnd(M, 'first')[1] + absEnd(M, 'last')[1]) / 2];
		const c = clientOf(cm); // dead centre of M — >100 px from both ends
		const routerEl = nodeLayerEl(router.id);
		fire(toolBtn('edge'), 'click', {});
		fire(routerEl, 'pointerdown', { clientX: 250, clientY: 520 });
		fire(svgEl, 'pointermove', { clientX: c.clientX, clientY: c.clientY });
		fire(svgEl, 'pointerup', { clientX: c.clientX, clientY: c.clientY });

		const edges = exportedModel().edges;
		expect(edges).toHaveLength(1);
		expect(edges[0].from).toBe(router.id);
		expect(edges[0].to).toBe(M.id); // the body hit — ends-only sampling missed this
	});

});