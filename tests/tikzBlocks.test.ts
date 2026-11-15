import { describe, it, expect } from 'vitest';
import {
	findTikzBlocks,
	buildRenderBlock,
	findExistingRender,
	computeRenderEdit,
	detectShading,
	TikzBlock,
} from '../src/tikzBlocks';

describe('findTikzBlocks', () => {
	it('finds a single backtick block with content', () => {
		const doc = 'before\n```tikz\n\\draw (0,0);\n```\nafter';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(1);
		expect(blocks[0].content).toBe('\\draw (0,0);');
		expect(blocks[0].line).toBe(2);
		expect(doc.slice(blocks[0].start, blocks[0].end)).toContain('```tikz');
	});

	it('ignores non-tikz fences', () => {
		const doc = '```javascript\nconst x = 1;\n```';
		expect(findTikzBlocks(doc)).toHaveLength(0);
	});

	it('handles an unmatched opening fence (returns no blocks)', () => {
		const doc = '```tikz\n\\draw (0,0);';
		expect(findTikzBlocks(doc)).toHaveLength(0);
	});

	it('handles multiple blocks and computes offsets correctly', () => {
		const doc = '```tikz\nA\n```\n\nmiddle\n\n```tikz\nB\nC\n```';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(2);
		expect(blocks[0].content).toBe('A');
		expect(blocks[1].content).toBe('B\nC');
		// Second block end == doc end
		expect(blocks[1].end).toBe(doc.length);
	});

	it('handles tilde fences', () => {
		const doc = '~~~tikz\n\\draw (0,0);\n~~~';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(1);
		expect(blocks[0].content).toBe('\\draw (0,0);');
	});

	it('requires the closing fence to be at least as long as the opening', () => {
		// Opening fence is 4 backticks; a 3-backtick line must NOT close it.
		const doc = '````tikz\nA\n```\nB\n````';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(1);
		expect(blocks[0].content).toBe('A\n```\nB');
	});

	it('allows up to 3 leading spaces', () => {
		const doc = '   ```tikz\nX\n   ```';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(1);
		expect(blocks[0].content).toBe('X');
	});

	it('treats blocks at doc end correctly (no trailing newline)', () => {
		const doc = '```tikz\n\\draw (0,0);\n```';
		const blocks = findTikzBlocks(doc);
		expect(blocks).toHaveLength(1);
		expect(blocks[0].end).toBe(doc.length);
	});
});

describe('buildRenderBlock', () => {
	it('produces the marked image block', () => {
		const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		expect(buildRenderBlock(id)).toBe(
			`<!-- tikz-local:v1 r=${id} -->\n![](:/${id})\n<!-- /tikz-local:v1 -->`,
		);
	});
});

describe('findExistingRender', () => {
	it('finds a render region after a block end', () => {
		const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		const doc = '```tikz\nA\n```\n\n<!-- tikz-local:v1 r=' + id + ' -->\n![](:/' + id + ')\n<!-- /tikz-local:v1 -->';
		const block = findTikzBlocks(doc)[0];
		const region = findExistingRender(doc, block.end);
		expect(region).not.toBeNull();
		expect(region!.resourceId).toBe(id);
		expect(doc.slice(region!.start, region!.end)).toContain('tikz-local:v1');
	});

	it('returns null when there is no render region', () => {
		const doc = '```tikz\nA\n```\n\nsome other text';
		const block = findTikzBlocks(doc)[0];
		expect(findExistingRender(doc, block.end)).toBeNull();
	});

	it('still finds region if the image line was manually edited (lenient)', () => {
		const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
		const doc = '```tikz\nA\n```\n<!-- tikz-local:v1 r=' + id + ' -->\n![](:/' + id + '/blah)\n<!-- /tikz-local:v1 -->';
		const block = findTikzBlocks(doc)[0];
		expect(findExistingRender(doc, block.end)!.resourceId).toBe(id);
	});
});

describe('computeRenderEdit', () => {
	const blockFixture = (): TikzBlock => {
		const doc = '```tikz\nA\n```';
		return findTikzBlocks(doc)[0];
	};

	it('inserts a new render after the fence (no existing)', () => {
		const doc = '```tikz\nA\n```';
		const id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
		const { edit, replacedResourceId } = computeRenderEdit(doc, blockFixture(), id);
		expect(replacedResourceId).toBeNull();
		expect(edit.from).toBe(doc.length);
		expect(edit.to).toBe(doc.length);
		expect(edit.insert).toContain(id);
	});

	it('replaces an existing render and returns the old resource id', () => {
		const oldId = 'cccccccccccccccccccccccccccccccc';
		const newId = 'dddddddddddddddddddddddddddddddd';
		const doc =
			'```tikz\nA\n```\n<!-- tikz-local:v1 r=' + oldId + ' -->\n![](:/' + oldId + ')\n<!-- /tikz-local:v1 -->';
		const { edit, replacedResourceId } = computeRenderEdit(doc, blockFixture(), newId);
		expect(replacedResourceId).toBe(oldId);
		expect(edit.insert).toContain(newId);
		expect(edit.insert).not.toContain(oldId);
	});
});

describe('detectShading', () => {
	it('detects \\shade', () => {
		expect(detectShading('\\shade (0,0) rectangle (1,1);').found).toBe(true);
	});
	it('detects shading= top/bottom', () => {
		expect(detectShading('\\draw[top color=red,bottom color=blue]').found).toBe(true);
	});
	it('detects left/right color', () => {
		expect(detectShading('\\draw[left color=red,right color=blue]').found).toBe(true);
	});
	it('returns nothing for plain draws', () => {
		const r = detectShading('\\draw (0,0) -- (1,1);');
		expect(r.found).toBe(false);
		expect(r.patterns).toEqual([]);
	});
});
describe('content-hash markers (skip-unchanged support)', () => {
	it('buildRenderBlock embeds the hash and findExistingRender reads it back', async () => {
		const { buildRenderBlock, findExistingRender, findTikzBlocks } = await import('../src/tikzBlocks');
		const id = 'e'.repeat(32);
		const doc = '```tikz\nA\n```\n\n' + buildRenderBlock(id, 'deadbeef');
		const block = findTikzBlocks(doc)[0];
		const region = findExistingRender(doc, block.end)!;
		expect(region.resourceId).toBe(id);
		expect(region.hash).toBe('deadbeef');
	});

	it('legacy markers without a hash parse with hash=null', async () => {
		const { findExistingRender, findTikzBlocks } = await import('../src/tikzBlocks');
		const id = 'f'.repeat(32);
		const doc = '```tikz\nA\n```\n<!-- tikz-local:v1 r=' + id + ' -->\n![](:/' + id + ')\n<!-- /tikz-local:v1 -->';
		const block = findTikzBlocks(doc)[0];
		const region = findExistingRender(doc, block.end)!;
		expect(region.resourceId).toBe(id);
		expect(region.hash).toBeNull();
	});

	it('hashBlockContent is deterministic, 8 hex chars, and change-sensitive', async () => {
		const { hashBlockContent } = await import('../src/tikzBlocks');
		const a = hashBlockContent('\\draw (0,0);');
		expect(a).toMatch(/^[0-9a-f]{8}$/);
		expect(hashBlockContent('\\draw (0,0);')).toBe(a);
		expect(hashBlockContent('\\draw (0,1);')).not.toBe(a);
		expect(hashBlockContent('')).toMatch(/^[0-9a-f]{8}$/);
	});
});
