import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry, svgEl, toolbarBtns } from './canvasHarness';

// ---------------------------------------------------------------------------
// Pointer-offset regressions (user report: "large offset between where I click
// and where the drawing appears"). Two bugs hid behind the harness's zero-size
// bounding rect, which made client coords == svg-local coords:
//   1. drawDrag.cm was built from raw clientX/Y instead of rect-corrected
//      local px -> line/arrow/curve anchored at the wrong world point.
//   2. drawPenPreview pre-transformed samples (p*zoom+pan) into edgeLayer,
//      which already lives inside the pan/zoom viewport group -> double
//      transform, preview thrown far from the cursor.
// These tests re-create real dialog geometry: the svg sits below the menu /
// toolbar / format rows, so its rect starts at (120, 80).
// ---------------------------------------------------------------------------

type El = any;
function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }
const RECT = { left: 120, top: 80, right: 1320, bottom: 780 };

describe('drawing tools honour the svg rect offset', () => {
	it('line anchors at the clicked point, not client coords', async () => {
		svgEl.getBoundingClientRect = () => ({ ...RECT });
		await bootView();
		// client (600,350)->(750,350) == local (480,270)->(630,270); pan starts
		// centred on 1200x700 => world cm -2.75..0.75 after the 0.25 grid snap,
		// midpoint -1. The client-coord bug would give +1.67 instead.
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { button: 0, pointerId: 40, clientX: 600, clientY: 350 });
		fire(svgEl, 'pointermove', { clientX: 750, clientY: 350 });
		fire(svgEl, 'pointerup', { button: 0, pointerId: 40, clientX: 750, clientY: 350 });
		const ln = exportedModel().nodes[0];
		expect(ln.type).toBe('line');
		expect(ln.x).toBeCloseTo(-1.0, 1);
		expect(ln.y).toBeCloseTo(1.75, 1); // local y 270 -> cm (350-270)/45 = 1.78 snapped
	});

	it('pen preview and commit stay under the cursor', async () => {
		svgEl.getBoundingClientRect = () => ({ ...RECT });
		await bootView();
		fire(toolBtn('pen'), 'click', {});
		fire(svgEl, 'pointerdown', { button: 0, pointerId: 41, clientX: 600, clientY: 350 });
		fire(svgEl, 'pointermove', { clientX: 640, clientY: 380 });
		// preview path must carry RAW world px (first sample = local-pan = -120,-80),
		// never the double-transformed 480,270.
		const edgeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'preview'); // v0.9.1: live previews ride the preview layer
		const prev = edgeLayer.children.find((c: El) => c._classes.has('connect-preview'));
		expect(prev, 'pen preview missing').toBeTruthy();
		expect(prev.getAttribute('d').startsWith('M-120,-80')).toBe(true);
		fire(svgEl, 'pointermove', { clientX: 680, clientY: 410 });
		fire(svgEl, 'pointermove', { clientX: 720, clientY: 440 });
		fire(svgEl, 'pointerup', { button: 0, pointerId: 41, clientX: 720, clientY: 440 });
		// bootView caches the module: test 1's line is still in the model, so
		// pick the ink stroke by type rather than assuming index 0.
		const ink = exportedModel().nodes.find((n: any) => n.type === 'ink');
		expect(ink, 'no ink committed').toBeTruthy();
		// samples span world px (-120,-80)..(0,10): bbox midpoint (-60,-35)
		expect(ink.x).toBeCloseTo(-60 / 45, 1);
		expect(ink.y).toBeCloseTo(35 / 45, 1);
	});
});
