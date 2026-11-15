import { describe, it, expect } from 'vitest';
import { findTikzBlocks, computeAllRenderEdits, buildRenderBlock } from '../src/tikzBlocks';

const ID_A = 'a'.repeat(32);
const ID_B = 'b'.repeat(32);
const ID_C = 'c'.repeat(32);
const ID_D = 'd'.repeat(32);

const DOC = [
	'# test',
	'',
	'```tikz',
	'\\begin{tikzpicture}',
	'  \\draw (0,0);',
	'\\end{tikzpicture}',
	'```',
	'',
	'text between',
	'',
	'```tikz',
	'\\begin{tikzpicture}',
	'  \\draw (1,1);',
	'\\end{tikzpicture}',
	'```',
	'',
	'```tikz',
	'\\begin{tikzpicture}',
	'  \\draw (2,2);',
	'\\end{tikzpicture}',
	'```',
	'',
].join('\n');

describe('computeAllRenderEdits (regression: multi-block offset shifting)', () => {
	it('inserts every marker directly after its own fence', () => {
		const blocks = findTikzBlocks(DOC);
		expect(blocks).toHaveLength(3);

		const ids = [ID_A, ID_B, ID_C];
		const all = computeAllRenderEdits(DOC, blocks, (i) => ({ id: ids[i] }));

		// Structural assertions on the evolved document:
		const markerA = all.doc.indexOf(`<!-- tikz-local:v1 r=${ID_A} -->`);
		const markerB = all.doc.indexOf(`<!-- tikz-local:v1 r=${ID_B} -->`);
		const markerC = all.doc.indexOf(`<!-- tikz-local:v1 r=${ID_C} -->`);
		// Markers appear in document order:
		expect(markerA).toBeLessThan(markerB);
		expect(markerB).toBeLessThan(markerC);
		// Each marker sits AFTER its own block's closing fence and BEFORE the next block:
		const fence1End = all.doc.indexOf('```', all.doc.indexOf('\\draw (0,0);'));
		const fence2Open = all.doc.indexOf('```tikz', markerA);
		expect(markerA).toBeGreaterThan(fence1End);
		expect(markerA).toBeLessThan(fence2Open);
		// Block contents are intact (no marker text leaked into code):
		expect(all.doc).toContain('\\draw (1,1);\n\\end{tikzpicture}\n```');
		expect(all.doc).not.toContain('\\draw (1,1);\n<!--');
		// No orphan resource replaced on first render:
		expect(all.replacedResourceIds).toEqual([]);
		expect(all.edits).toHaveLength(3);
	});

	it('re-render replaces markers in place and reports all old resources', () => {
		const blocks = findTikzBlocks(DOC);
		const ids = [ID_A, ID_B, ID_C];
		const first = computeAllRenderEdits(DOC, blocks, (i) => ({ id: ids[i] }));

		// Second render with new ids on the evolved document:
		const blocks2 = findTikzBlocks(first.doc);
		expect(blocks2).toHaveLength(3);
		// Contents must still be clean code:
		expect(blocks2[1].content).toBe('\\begin{tikzpicture}\n  \\draw (1,1);\n\\end{tikzpicture}');

		const ids2 = [ID_D, ID_D.replace(/d/g, 'e'), ID_D.replace(/d/g, 'f')];
		const second = computeAllRenderEdits(first.doc, blocks2, (i) => ({ id: ids2[i] }));
		expect(second.replacedResourceIds.sort()).toEqual([ID_A, ID_B, ID_C].sort());
		// New markers are present, old ones gone:
		expect(second.doc).toContain(`r=${ids2[0]}`);
		expect(second.doc).not.toContain(`r=${ID_A}`);
		// Still exactly 3 marker regions:
		expect(second.doc.match(/tikz-local:v1 r=/g)).toHaveLength(3);
		// Code blocks still intact:
		expect(second.doc).toContain('\\draw (2,2);\n\\end{tikzpicture}\n```');
	});

	it('skips failed blocks without disturbing others', () => {
		const blocks = findTikzBlocks(DOC);
		// Middle block "failed to compile" (null):
		const all = computeAllRenderEdits(DOC, blocks, (i) => (i === 1 ? null : { id: i === 0 ? ID_A : ID_C }));
		expect(all.edits).toHaveLength(2);
		expect(all.doc).toContain(`r=${ID_A}`);
		expect(all.doc).toContain(`r=${ID_C}`);
		// Middle block has no marker after its fence:
		const midFenceEnd = all.doc.indexOf('```', all.doc.indexOf('\\draw (1,1);'));
		const afterMid = all.doc.slice(midFenceEnd, midFenceEnd + 40);
		expect(afterMid).not.toContain('tikz-local');
	});

	it('matches buildRenderBlock output for single block docs', () => {
		const doc = '```tikz\nX\n```';
		const blocks = findTikzBlocks(doc);
		const all = computeAllRenderEdits(doc, blocks, () => ({ id: ID_A }));
		expect(all.edits).toHaveLength(1);
		expect(all.doc).toBe(doc + '\n' + buildRenderBlock(ID_A));
	});
});