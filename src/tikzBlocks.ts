// Pure functions for locating TikZ code blocks in a Joplin markdown document
// and managing the marked render regions around them. No Joplin/Node imports:
// everything here is unit-testable on plain Node.
//
// Document model (markdown source as held by the CM6 editor):
//
//   ```tikz
//   \begin{tikzpicture} ... \end{tikzpicture}
//   ```
//   <!-- tikz-local:v1 r=<resourceId> -->
//   ![](:/<resourceId>)
//   <!-- /tikz-local:v1 -->

export interface TikzBlock {
	/** Offset of the first character of the opening fence line. */
	start: number;
	/** Offset just past the end of the closing fence line (includes its newline). */
	end: number;
	/** The raw lines between the fences, joined with "\n" (no trailing newline). */
	content: string;
	/** 1-based line number of the opening fence. */
	line: number;
}

export interface RenderRegion {
	start: number;
	end: number;
	resourceId: string;
	/** Content hash stored in the marker, or null for pre-hash markers. */
	hash: string | null;
}

/**
 * FNV-1a 32-bit hash (8 hex chars). Pure and dependency-free (the plugin runs
 * in an Electron renderer where Node's crypto is not guaranteed) — plenty for
 * detecting "did this block's source change since its last render".
 */
export function hashBlockContent(s: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, '0');
}

const OPEN_FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*(tikz)\b\s*.*$/i;

/**
 * Finds all ```tikz fenced blocks in the document.
 * Handles backtick and tilde fences of any length >= 3, up to 3 leading
 * spaces (CommonMark), and requires a matching closing fence of the same
 * character and at least the same length.
 */
export function findTikzBlocks(doc: string): TikzBlock[] {
	const lines = doc.split('\n');
	// Precompute line start offsets (line i starts at lineStarts[i]).
	const lineStarts: number[] = new Array(lines.length);
	let offset = 0;
	for (let i = 0; i < lines.length; i++) {
		lineStarts[i] = offset;
		offset += lines[i].length + 1; // +1 for the \n
	}

	const blocks: TikzBlock[] = [];
	let i = 0;
	while (i < lines.length) {
		const openMatch = lines[i].match(OPEN_FENCE_RE);
		if (!openMatch) {
			i++;
			continue;
		}
		const fenceChar = openMatch[1][0];
		const fenceLen = openMatch[1].length;
		const startLine = i;

		let closeLine = -1;
		// Closing fence: same char, >= fenceLen repetitions, only whitespace after.
		// Neither ` nor ~ is a regex metacharacter, so no escaping is needed.
		const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
		for (let j = i + 1; j < lines.length; j++) {
			if (closeRe.test(lines[j])) {
				closeLine = j;
				break;
			}
		}

		if (closeLine < 0) {
			// Unmatched opening fence: not a block, keep scanning after it.
			i++;
			continue;
		}

		const content = lines.slice(startLine + 1, closeLine).join('\n');
		// End offset: just past the closing fence AND its newline, if present.
		// closeLine === lines.length - 1 means the doc has no trailing newline,
		// so no +1 is added for a newline that doesn't exist.
		const hasTrailingNewline = closeLine < lines.length - 1;
		blocks.push({
			start: lineStarts[startLine],
			end: lineStarts[closeLine] + lines[closeLine].length + (hasTrailingNewline ? 1 : 0),
			content,
			line: startLine + 1,
		});
		i = closeLine + 1;
	}
	return blocks;
}

/**
 * Builds the marked render block inserted after a code fence. The optional
 * content hash lets later renders skip blocks whose source hasn't changed.
 */
export function buildRenderBlock(resourceId: string, hash?: string): string {
	const h = hash ? `h=${hash} ` : '';
	return `<!-- tikz-local:v1 ${h}r=${resourceId} -->\n![](:/${resourceId})\n<!-- /tikz-local:v1 -->`;
}

/**
 * Finds an existing render region located after the given offset. The region
 * is matched leniently: marker-start … marker-end with up to 400 characters in
 * between, so partial manual edits of the image line do not break re-render.
 * Leading whitespace between the fence and the marker is NOT consumed (it is
 * preserved when the region is replaced).
 */
export function findExistingRender(doc: string, fromOffset: number): RenderRegion | null {
	if (fromOffset < 0 || fromOffset > doc.length) return null;
	const tail = doc.slice(fromOffset);
	// Skip whitespace (including blank lines) to locate the marker start.
	let pos = 0;
	while (pos < tail.length && /\s/.test(tail[pos])) pos++;

	const regionRe = /^<!--\s*tikz-local:v1\s+(?:h=([0-9a-f]{8})\s+)?r=([a-f0-9]{32})\s*-->[\s\S]{0,400}?<!--\s*\/tikz-local:v1\s*-->/;
	const m = tail.slice(pos).match(regionRe);
	if (!m) return null;

	return {
		start: fromOffset + pos,
		end: fromOffset + pos + m[0].length,
		resourceId: m[2],
		hash: m[1] ?? null,
	};
}

export interface TikzEdit {
	from: number;
	to: number;
	insert: string;
}

/**
 * Computes the single edit that renders one block: replaces an existing
 * render region after the fence, or inserts a new one right after it.
 */
export function computeRenderEdit(doc: string, block: TikzBlock, resourceId: string, hash?: string): { edit: TikzEdit; replacedResourceId: string | null } {
	const existing = findExistingRender(doc, block.end);
	if (existing) {
		return {
			edit: { from: existing.start, to: existing.end, insert: buildRenderBlock(resourceId, hash) },
			replacedResourceId: existing.resourceId,
		};
	}
	return {
		edit: { from: block.end, to: block.end, insert: `\n${buildRenderBlock(resourceId, hash)}` },
		replacedResourceId: null,
	};
}

export interface AllRenderEdits {
	/** The document after applying all edits (for callers that track it locally). */
	doc: string;
	/** Edits in document order — safe to apply in a single editor transaction. */
	edits: TikzEdit[];
	/** Resource ids of render regions that were replaced (for orphan cleanup). */
	replacedResourceIds: string[];
}

/**
 * Computes edits for ALL rendered blocks at once, in the coordinate system of
 * the ORIGINAL document (before any edit is applied). This is exactly what
 * CodeMirror 6 expects when several changes are dispatched in a single
 * transaction: positions are interpreted relative to the pre-transaction
 * document and CM6 maps them through each other internally (changes must be
 * sorted and non-overlapping — block fences never overlap by construction).
 *
 * `resourceIdFor(i)` returns `{ id, hash? }` for block i, or null to skip it
 * (e.g. compilation failed, or the existing render is already up to date).
 *
 * The returned `doc` (original doc with all edits applied) is provided for
 * callers that track the document locally; it is built by applying the edits
 * in reverse order so their original coordinates stay valid.
 */
export function computeAllRenderEdits(
	doc: string,
	blocks: TikzBlock[],
	resourceIdFor: (index: number) => { id: string; hash?: string } | null,
): AllRenderEdits {
	const edits: TikzEdit[] = [];
	const replacedResourceIds: string[] = [];
	for (let i = 0; i < blocks.length; i++) {
		const res = resourceIdFor(i);
		if (!res) continue;
		// Original-document coordinates: each block's own existing-render
		// region (if any) is found by scanning forward from its fence; other
		// blocks' edits never affect these positions.
		const ce = computeRenderEdit(doc, blocks[i], res.id, res.hash);
		edits.push(ce.edit);
		if (ce.replacedResourceId) replacedResourceIds.push(ce.replacedResourceId);
	}
	let finalDoc = doc;
	for (const e of [...edits].sort((a, b) => b.from - a.from)) {
		finalDoc = finalDoc.slice(0, e.from) + e.insert + finalDoc.slice(e.to);
	}
	return { doc: finalDoc, edits, replacedResourceIds };
}

export interface ShadingDetection {
	found: boolean;
	patterns: string[];
}

const SHADING_PATTERNS: Array<[string, RegExp]> = [
	['\\shade', /\\shade\b/],
	['shading=…', /\bshading\s*=/],
	['top/bottom color=…', /\b(top|bottom)\s+color\s*=/],
	['left/right color=…', /\b(left|right)\s+color\s*=/],
];

/**
 * Detects TikZ shading features that Tectonic (XeTeX) cannot render — see
 * toolchain.md. Used to warn the user that the image may be incomplete.
 */
export function detectShading(source: string): ShadingDetection {
	const patterns: string[] = [];
	for (const [name, re] of SHADING_PATTERNS) {
		if (re.test(source)) patterns.push(name);
	}
	return { found: patterns.length > 0, patterns };
}
