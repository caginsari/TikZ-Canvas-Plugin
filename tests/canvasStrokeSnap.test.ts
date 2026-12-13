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

/** The live draw-preview group (inside the edges layer), or null. */
function drawPreview(): El | null {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	const edges = viewport.children.find((c: El) => c._attrs && c._attrs.id === 'edges');
	return edges.children.find((c: El) => c._attrs && c._attrs.id === 'drawPreview') || null;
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
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 640 });
		fire(svgEl, 'pointermove', { clientX: 700, clientY: 660 });
		const prev2 = drawPreview();
		const active2 = prev2 ? prev2.children.filter((c: El) => c._classes && c._classes.has('snap-dot-active')) : [];
		expect(active2.length).toBe(0);
		fire(svgEl, 'pointerup', { clientX: 700, clientY: 660 });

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

});