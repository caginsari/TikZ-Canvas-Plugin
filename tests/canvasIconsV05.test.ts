import { describe, it, expect } from 'vitest';
import { nodeSnippet, parseElementSnippet, generateTikz, CANVAS_TYPES, CANVAS_LIBRARY } from '../src/tikzGen';
import { bootView, exportedModel, fire, registry, svgEl } from './canvasHarness';

// ---------------------------------------------------------------------------
// v0.5 acceptance tests: detail upgrades (server LEDs, host power button +
// drive slot, cloud upload/download arrows), the three new icons
// (modem / vpn / monitor), and multi-select distribute (equal spacing).
// ---------------------------------------------------------------------------

type El = any;

describe('v0.5 icon detail upgrades', () => {
	it('server pic carries a status LED per rack unit (pic + variant spec)', () => {
		const tex = generateTikz({ nodes: [{ id: 'S1', type: 'server', x: 0, y: 0, label: '', fillColor: '#336699' }], edges: [] } as any);
		expect(tex).toContain('(1.9mm,2.5mm)'); // LED per rack unit in the recoloured variant too
		expect(tex).toContain('(1.9mm,-0.5mm)');
	});

	it('host pic carries a power button and drive slot', () => {
		const tex = generateTikz({ nodes: [{ id: 'H1', type: 'host', x: 0, y: 0, label: '', strokeColor: '#cc0000' }], edges: [] } as any);
		expect(tex).toContain('(-2.8mm,-1.5mm)'); // power button
		expect(tex).toContain('(0.5mm,-1.5mm) -- (2.8mm,-1.5mm)'); // drive slot
	});

	it('cloud is white-filled with upload/download arrows, and variants keep them', () => {
		const plain = generateTikz({ nodes: [{ id: 'C1', type: 'cloud', x: 0, y: 0, label: '' }], edges: [] } as any);
		expect(plain).toContain('fill=white');
		expect(plain).toContain('(-1.6mm,-2.2mm) -- (-1.6mm,1.8mm)'); // upload arrow
		expect(plain).toContain('(1.6mm,1.8mm) -- (1.6mm,-2.2mm)'); // download arrow
		// recoloured cloud: the variant pic def must still draw the arrows
		const styled = generateTikz({ nodes: [{ id: 'C2', type: 'cloud', x: 0, y: 0, label: '', fillColor: '#336699' }], edges: [] } as any);
		expect(styled).toContain('(-1.6mm,-2.2mm) -- (-1.6mm,1.8mm)');
	});
});

describe('v0.5 new icons (modem / vpn / monitor)', () => {
	const NEW: Array<[string, string]> = [['modem', 'modem'], ['vpn', 'padlock'], ['monitor', 'monitor']];

	it('registered, library-listed and snippet/parse round-trips', () => {
		for (const [type, pic] of NEW) {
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

	it('style overrides emit variant pics that keep the detail strokes', () => {
		const tex = generateTikz({ nodes: [
			{ id: 'M1', type: 'modem', x: 0, y: 0, label: '', fillColor: '#336699' },
			{ id: 'V1', type: 'vpn', x: 0, y: -4, label: '', strokeColor: '#cc0000' },
			{ id: 'W1', type: 'monitor', x: 0, y: 4, label: '', fillColor: '#336699' },
		], edges: [] } as any);
		expect(tex).not.toContain('at (0,0) {modem};'); // swapped for recoloured variants
		expect(tex).toContain('(2.2mm,0.6mm) -- (3mm,3.4mm)'); // antenna survives recolouring
		expect(tex).toContain('arc (0:180:1.6mm)'); // shackle survives
		expect(tex).toContain('(-3.2mm,0.3mm) rectangle (3.2mm,2.7mm)'); // inner screen survives
	});
});

describe('v0.5 distribute selection', () => {
	function drop(type: string, x: number, y: number): void {
		fire(registry['canvasWrap'] as El, 'drop', { clientX: x, clientY: y, dataTransfer: { getData: () => type } });
	}
	function nodeGs(): El[] {
		const layer = svgEl.children[1].children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
		return exportedModel().nodes.map((n: any) => layer.children.find((c: El) => c.dataset.id === n.id));
	}

	it('distributes 3+ elements with equal gaps; refuses fewer than 3', async () => {
		await bootView();
		drop('rect', 400, 350);
		drop('rect', 620, 350);
		drop('rect', 900, 350);
		const [g0, g1, g2] = nodeGs();
		fire(g0, 'pointerdown', { button: 0, pointerId: 30, clientX: 400, clientY: 350 });
		fire(registry['canvas'] as El, 'pointerup', {});
		fire(g1, 'pointerdown', { button: 0, pointerId: 31, clientX: 620, clientY: 350, ctrlKey: true });
		fire(g2, 'pointerdown', { button: 0, pointerId: 32, clientX: 900, clientY: 350, ctrlKey: true });
		expect((registry['stSel'] as El).textContent).toBe('Sel: 3');

		const before = exportedModel().nodes.map((n: any) => n.x);
		fire(registry['distHBtn'] as El, 'click', {});
		const after = exportedModel().nodes;
		expect(after[0].x).toBeCloseTo(before[0], 1); // outer members stay put
		expect(after[2].x).toBeCloseTo(before[2], 1);
		const gap1 = after[1].x - after[0].x;
		const gap2 = after[2].x - after[1].x;
		expect(Math.abs(gap1 - gap2)).toBeLessThan(0.05); // equal spacing
		expect((registry['stHint'] as El).textContent).toContain('Distributed 3 elements');

		// drop back to two members -> hint, no movement
		fire(g2, 'pointerdown', { button: 0, pointerId: 33, clientX: 900, clientY: 350, ctrlKey: true });
		const snap = exportedModel().nodes.map((n: any) => n.x);
		fire(registry['distHBtn'] as El, 'click', {});
		expect((registry['stHint'] as El).textContent).toContain('Select 3 or more');
		expect(exportedModel().nodes.map((n: any) => n.x)).toEqual(snap);

		// vertical distribution on a fresh selection
		drop('rect', 500, 200);
		drop('rect', 500, 420);
		drop('rect', 500, 700);
		const m = exportedModel().nodes;
		const gs = nodeGs();
		fire(gs[3], 'pointerdown', { button: 0, pointerId: 34, clientX: 500, clientY: 200 });
		fire(registry['canvas'] as El, 'pointerup', {});
		fire(gs[4], 'pointerdown', { button: 0, pointerId: 35, clientX: 500, clientY: 420, ctrlKey: true });
		fire(gs[5], 'pointerdown', { button: 0, pointerId: 36, clientX: 500, clientY: 700, ctrlKey: true });
		fire(registry['distVBtn'] as El, 'click', {});
		const ys = exportedModel().nodes.slice(3).map((n: any) => n.y);
		expect(Math.abs((ys[1] - ys[0]) - (ys[2] - ys[1]))).toBeLessThan(0.05);
	});
});
