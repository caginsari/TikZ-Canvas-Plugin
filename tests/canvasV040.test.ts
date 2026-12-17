import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, docKeyDown, registry, svgEl, toolbarBtns } from './canvasHarness';
import { nodeSnippet, parseElementSnippet, curveControls, CANVAS_TYPES, CANVAS_LIBRARY } from '../src/tikzGen';

// ---------------------------------------------------------------------------
// v0.4.0 acceptance tests: the six new network icons (registry + snippet +
// parse round-trip), the freehand pen tool (ink → plot[smooth]), Bézier curve
// vertex editing (endpoint/control handles, Shift-flipped bend), PowerPoint-
// style alignment guides while moving, and inspector z-order buttons.
// ---------------------------------------------------------------------------

type El = any;

function toolBtn(name: string): El { return toolbarBtns.find((b) => b.dataset.tool === name); }

describe('v0.4.0 new network icons (generator layer)', () => {
	const NEW_ICONS: Array<[string, string]> = [
		['database', 'database'], ['laptop', 'laptop'], ['mobile', 'mobile'],
		['printer', 'printer'], ['ap', 'wifiap'], ['internet', 'globe'],
	];

	it('every new icon is registered, library-listed and snippet/parse round-trips', () => {
		for (const [type, pic] of NEW_ICONS) {
			const def = CANVAS_TYPES.find((t) => t.type === type);
			expect(def, `${type} missing from CANVAS_TYPES`).toBeTruthy();
			expect(def!.category).toBe('network');
			expect(CANVAS_LIBRARY.some((l) => l.id === type && l.kind === 'node'), `${type} missing from library`).toBe(true);
			const snip = nodeSnippet({ id: 'X1', type: type as any, x: 0, y: 0, label: 'L1' });
			expect(snip).toContain(`\\pic at (0,0) {${pic}};`);
			const parsed = parseElementSnippet(snip);
			expect(parsed, `${type} snippet did not parse`).toBeTruthy();
			expect(parsed!.type).toBe(type);
			expect(parsed!.label).toBe('L1');
		}
	});

	it('style overrides on a new icon emit a variant pic reference', () => {
		const snip = nodeSnippet({ id: 'D1', type: 'database', x: 0, y: 0, label: '', fillColor: '#336699' });
		expect(snip).not.toContain('{database};'); // swapped for the recoloured variant
		expect(snip).toContain('\\pic at (0,0) {');
	});

	it('curveControls sign flips the bend side', () => {
		const a: [number, number] = [-3, 0], b: [number, number] = [3, 0];
		const up = curveControls(a, b);
		const down = curveControls(a, b, -1);
		expect(up[0][1]).toBeCloseTo(2.4);
		expect(down[0][1]).toBeCloseTo(-2.4);
		expect(up[1][0]).toBeCloseTo(down[1][0]); // along-chord position unchanged
	});

	it('ink snippet emits a smooth plot and parses back to pts', () => {
		const snip = nodeSnippet({ id: 'I1', type: 'ink', x: 0, y: 0, label: '', pts: [[-1, 0], [0, 1], [1, 0]] });
		expect(snip).toContain('\\draw[thick] plot[smooth, tension=0.5] coordinates {(-1,0) (0,1) (1,0)};');
		const p = parseElementSnippet(snip);
		expect(p!.type).toBe('ink');
		expect(p!.pts).toEqual([[-1, 0], [0, 1], [1, 0]]);
	});
});

describe('v0.4.0 canvas interactions', () => {
	it('pen draws ink; curve vertices edit; Shift flips; guides snap; z-order works', async () => {
		await bootView();
		const state = (): any => exportedModel();
		const sourceText = (): string => registry['sourceView'].innerHTML.replace(/<[^>]*>/g, '');
		const nodeLayer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes'); // viewport > nodes
		const overlay = svgEl.children[2];
		function nodeEl(id: string): El { return nodeLayer.querySelector(`g.node[data-id="${id}"]`); }
		function ovByClass(cls: string): El[] { return overlay.children.filter((c: El) => c._classes.has(cls)); }

		// --- pen: freehand zigzag commits an ink stroke --------------------
		fire(toolBtn('pen'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 400, clientY: 500 });
		for (let i = 1; i <= 10; i++) {
			fire(svgEl, 'pointermove', { clientX: 400 + i * 30, clientY: 500 + (i % 2 ? -20 : 20) });
		}
		fire(svgEl, 'pointerup', {});
		const ink = state().nodes[0];
		expect(ink.type).toBe('ink');
		expect(ink.pts.length).toBeGreaterThanOrEqual(3);
		expect(sourceText()).toContain('plot[smooth, tension=0.5] coordinates {');
		// undo removes it again (one step per gesture)
		docKeyDown({ key: 'z', ctrlKey: true });
		expect(state().nodes.length).toBe(0);
		docKeyDown({ key: 'z', ctrlKey: true, shiftKey: true }); // redo — keep the ink for context
		expect(state().nodes[0].type).toBe('ink');

		// --- curve: drawn with auto bend, then reshaped via vertex handles --
		fire(toolBtn('curve'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 410 });
		fire(svgEl, 'pointermove', { clientX: 720, clientY: 410 });
		fire(svgEl, 'pointerup', { clientX: 720, clientY: 410 });
		const cur = state().nodes[1];
		expect(cur.type).toBe('curve');
		const origPts = JSON.parse(JSON.stringify(cur.pts));

		// The selection overlay shows the vertex-editing set: 2 endpoint squares,
		// 2 control circles, 2 dashed arms — and NO scale handles for strokes.
		expect(ovByClass('sel-vtx').length).toBe(2);
		expect(ovByClass('sel-ctrl').length).toBe(2);
		expect(ovByClass('sel-arm').length).toBe(2);
		expect(ovByClass('sel-handle').length).toBe(0);

		// Drag control 1 (pts[1]) by (+45,−45)px → local cm delta (+1,+1).
		const c1 = ovByClass('sel-ctrl')[0];
		const cx0 = parseFloat(c1.getAttribute('cx')), cy0 = parseFloat(c1.getAttribute('cy'));
		fire(c1, 'pointerdown', {});
		fire(svgEl, 'pointermove', { clientX: cx0 + 45, clientY: cy0 - 45 });
		fire(svgEl, 'pointerup', {});
		const shaped = state().nodes[1];
		expect(shaped.pts[1]).toEqual([Math.round((origPts[1][0] + 1) * 100) / 100, Math.round((origPts[1][1] + 1) * 100) / 100]);
		expect(shaped.pts[0]).toEqual(origPts[0]); // endpoints untouched
		expect(shaped.pts[3]).toEqual(origPts[3]);
		expect(sourceText()).toContain(`controls (${shaped.pts[1][0]},${shaped.pts[1][1]})`);

		// Undo restores the auto-bent curve…
		docKeyDown({ key: 'z', ctrlKey: true });
		expect(state().nodes[1].pts).toEqual(origPts);

		// …then drag endpoint 0 by +90px (+2cm): it moves alone and its control
		// arm translates with it (tangent shape preserved at that end). Undo
		// restores the selection too, so the vertex handles are back on overlay.
		const v0 = ovByClass('sel-vtx')[0];
		const vx0 = parseFloat(v0.getAttribute('x')) + 3.5, vy0 = parseFloat(v0.getAttribute('y')) + 3.5;
		fire(v0, 'pointerdown', {});
		fire(svgEl, 'pointermove', { clientX: vx0 + 90, clientY: vy0 });
		fire(svgEl, 'pointerup', {});
		const stretched = state().nodes[1];
		expect(stretched.pts[0]).toEqual([origPts[0][0] + 2, origPts[0][1]]);
		expect(stretched.pts[1]).toEqual([Math.round((origPts[1][0] + 2) * 100) / 100, origPts[1][1]]);
		expect(stretched.pts[3]).toEqual(origPts[3]); // far endpoint stays put
		docKeyDown({ key: 'z', ctrlKey: true }); // back to the auto bend

		// --- Shift while drawing flips the bend side -------------------------
		fire(toolBtn('curve'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 450, clientY: 200 });
		fire(svgEl, 'pointermove', { clientX: 720, clientY: 200, shiftKey: true });
		fire(svgEl, 'pointerup', { clientX: 720, clientY: 200 });
		const flipped = state().nodes[2];
		expect(flipped.type).toBe('curve');
		expect(flipped.pts[1][1]).toBeLessThan(0); // controls below the chord now
		docKeyDown({ key: 'z', ctrlKey: true });

		// --- alignment guides: grid OFF, line centre magnetised to router ----
		fire(registry['snapBtn'], 'click', {}); // snapEnabled = false → raw positions
		fire(registry['canvasWrap'], 'drop', { clientX: 600, clientY: 350, dataTransfer: { getData: () => 'router' } });
		const router = state().nodes.find((n: any) => n.type === 'router');
		expect(router.x).toBe(0);
		fire(toolBtn('line'), 'click', {});
		fire(svgEl, 'pointerdown', { clientX: 480, clientY: 560 });
		fire(svgEl, 'pointermove', { clientX: 700, clientY: 560 });
		fire(svgEl, 'pointerup', { clientX: 700, clientY: 560 });
		const line = state().nodes.find((n: any) => n.type === 'line');
		expect(line.x).not.toBe(router.x); // resting off-centre (no guides at rest)
		// Drag the line so its origin lands ~0.1cm right of the router centre:
		// inside the 7px magnet window → pulled onto exact alignment + guide.
		fire(toolBtn('select'), 'click', {}); // select tool: node presses move, not draw
		fire(nodeEl(line.id), 'pointerdown', { clientX: line.x * 45 + 600, clientY: -line.y * 45 + 350 });
		fire(svgEl, 'pointermove', { clientX: 604.5, clientY: 560 });
		expect(ovByClass('snap-guide').length).toBeGreaterThan(0); // guide painted mid-drag
		fire(svgEl, 'pointerup', {});
		const aligned = state().nodes.find((n: any) => n.type === 'line');
		expect(aligned.x).toBe(router.x); // magnetised to the router's centre line
		expect(ovByClass('snap-guide').length).toBe(0); // guides live only during the drag
		fire(registry['snapBtn'], 'click', {}); // grid back on

		// --- z-order: Front/Back reorder the model (draw order = array order)
		fire(registry['canvasWrap'], 'drop', { clientX: 500, clientY: 250, dataTransfer: { getData: () => 'box' } });
		fire(registry['canvasWrap'], 'drop', { clientX: 750, clientY: 250, dataTransfer: { getData: () => 'server' } });
		const ids = state().nodes.map((n: any) => n.id);
		const boxId = ids[ids.length - 2], srvId = ids[ids.length - 1];
		fire(nodeEl(boxId), 'pointerdown', { clientX: 500, clientY: 250 });
		fire(svgEl, 'pointerup', {});
		expect(registry['inspFront']).toBeTruthy();
		fire(registry['inspFront'], 'click', {});
		let order = state().nodes.map((n: any) => n.id);
		expect(order[order.length - 1]).toBe(boxId); // box now last → drawn on top
		fire(nodeEl(boxId), 'pointerdown', { clientX: 500, clientY: 250 });
		fire(svgEl, 'pointerup', {});
		fire(registry['inspBack'], 'click', {});
		order = state().nodes.map((n: any) => n.id);
		expect(order[0]).toBe(boxId); // sent to the very back
		// The TikZ scopes follow the array order (compare the pic references —
		// bare type names also occur in the embedded model comment).
		const src = sourceText();
		expect(src.indexOf('{boxicon};')).toBeLessThan(src.indexOf('{server};'));
	});
});
