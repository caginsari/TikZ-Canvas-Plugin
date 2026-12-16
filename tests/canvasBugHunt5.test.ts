import { describe, it, expect } from 'vitest';
import { replaceBlockInterior, editsFromState } from '../src/canvasDialog';
import { findTikzBlocks } from '../src/tikzBlocks';
import { generateTikz, CanvasModel } from '../src/tikzGen';

// Bug-hunt cycle 5 regressions (see BUGS.md): the Apply path's block surgery.
// B14: an EMPTY ```tikz block used to get raw TeX inserted OUTSIDE its fences
// (with \begin{tikzpicture} stripped) — note corruption. B15: consecutive "+"
// tabs all inserted at the SAME offset, leaving their order to CM6 internals.

function applyEdits(doc: string, edits: Array<{ from: number; to: number; insert: string }>): string {
	let out = doc;
	for (const e of [...edits].sort((a, b) => b.from - a.from)) {
		out = out.slice(0, e.from) + e.insert + out.slice(e.to);
	}
	return out;
}

describe('bug-hunt cycle 5 regressions', () => {
	const code: string = generateTikz({
		nodes: [{ id: 'n0', type: 'router', x: 0, y: 0, label: 'R1' }],
		edges: [],
	} as CanvasModel);

	it('B14: an empty ```tikz block is replaced WHOLE — no raw TeX outside fences', () => {
		const doc = 'before\n```tikz\n```\nafter';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(1);
		const e = replaceBlockInterior(doc, blocks[0], code)!;
		expect(e).toBeTruthy();
		const out = applyEdits(doc, [e]);
		// Exactly one well-formed block remains, carrying the full generated code.
		const back = findTikzBlocks(out);
		expect(back).toHaveLength(1);
		expect(back[0].content).toBe(code);
		// Surrounding text intact, nothing leaked outside the fences: stripping
		// the (single) block region must leave exactly 'before\nafter'.
		expect(out.startsWith('before\n```tikz\n')).toBe(true);
		expect(out).toContain('\n```\nafter');
		const outside = out.slice(0, back[0].start) + out.slice(back[0].end);
		expect(outside).toBe('before\nafter');
	});

	it('B14b: a non-empty block still replaces its interior only', () => {
		const doc = 'x\n```tikz\nOLD\n```\ny';
		const b = findTikzBlocks(doc)[0];
		const e = replaceBlockInterior(doc, b, 'NEW')!;
		expect(e.from).toBeGreaterThan(b.start); // interior, not the whole block
		expect(applyEdits(doc, [e])).toBe('x\n```tikz\nNEW\n```\ny');
	});

	it('B14c: identical interior content is a no-op (null)', () => {
		const doc = 'x\n```tikz\nSAME\n```\ny';
		const b = findTikzBlocks(doc)[0];
		expect(replaceBlockInterior(doc, b, 'SAME')).toBeNull();
	});

	it('B15: consecutive "+" tabs chain their offsets — sorted, ordered, both land', () => {
		const doc = 'start\n```tikz\nA\n```\nend';
		const blocks = findTikzBlocks(doc);
		const state: any = { v2: { figures: [
			{ label: 'F1', dirty: false, model: { nodes: [], edges: [] } },          // untouched → skipped
			{ label: '+1', dirty: true, model: { nodes: [{ id: 'x0', type: 'router', x: 0, y: 0, label: '' }], edges: [] } },
			{ label: '+2', dirty: true, model: { nodes: [{ id: 'y0', type: 'box', x: 1, y: 0, label: '' }], edges: [] } },
		] } };
		const figures: any[] = [{ label: 'F1', model: { nodes: [], edges: [] }, hadModel: true, targetBlock: 0 }];
		const edits = editsFromState(state, doc, blocks as any, 0, figures);
		expect(edits).toHaveLength(2); // only the two dirty "+" tabs insert
		// Sorted and non-overlapping by construction (B15): the second insert
		// starts at/after the first one's end — never both at the same offset.
		expect(edits[1].from).toBeGreaterThanOrEqual(edits[0].from + edits[0].insert.length);
		const out = applyEdits(doc, edits);
		const found = findTikzBlocks(out);
		expect(found).toHaveLength(3); // original + two new tabs, in tab order
		expect(found[1].content).toContain('"id":"x0"');
		expect(found[2].content).toContain('"id":"y0"');
		expect(out.startsWith('start\n')).toBe(true);
		expect(out.endsWith('\nend') || out.includes('\nend')).toBe(true);
	});

	it('B15b: a dirty existing tab replaces its own block; "+" tabs still chain after it', () => {
		const doc = 'a\n```tikz\nOLD\n```\nb';
		const blocks = findTikzBlocks(doc);
		const state: any = { v2: { figures: [
			{ label: 'F1', dirty: true, model: { nodes: [{ id: 'm0', type: 'rect', x: 0, y: 0, label: 'M' }], edges: [] } },
			{ label: '+1', dirty: true, model: { nodes: [{ id: 'p0', type: 'box', x: 2, y: 0, label: '' }], edges: [] } },
		] } };
		const figures: any[] = [{ label: 'F1', model: { nodes: [], edges: [] }, hadModel: true, targetBlock: 0 }];
		const edits = editsFromState(state, doc, blocks as any, 0, figures);
		expect(edits).toHaveLength(2);
		const out = applyEdits(doc, edits);
		const found = findTikzBlocks(out);
		expect(found).toHaveLength(2);
		expect(found[0].content).toContain('"id":"m0"'); // replaced in place
		expect(found[1].content).toContain('"id":"p0"'); // new tab after the last block
	});
});
