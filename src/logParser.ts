// Parses Tectonic's TeX log to extract a user-facing error excerpt.
// Pure functions, no Node imports — unit-testable.

export interface ParsedError {
	/** Multi-line excerpt of the first TeX error, ready to show the user. */
	excerpt: string;
	/** Line number in the wrapper .tex file that the error points at (l.<N>). */
	texLine?: number;
}

/**
 * Finds the first TeX error ("! " line) in the log and returns a short
 * excerpt plus the `l.<N>` line reference if present.
 */
export function parseTectonicLog(logText: string): ParsedError | null {
	if (!logText) return null;
	const lines = logText.split('\n');
	for (let i = 0; i < lines.length; i++) {
		if (!/^! /.test(lines[i])) continue;
		const excerpt = lines.slice(i, Math.min(i + 12, lines.length)).join('\n').trimEnd();
		let texLine: number | undefined;
		for (let j = i; j < Math.min(i + 6, lines.length); j++) {
			const m = lines[j].match(/^l\.(\d+)/);
			if (m) {
				texLine = parseInt(m[1], 10);
				break;
			}
		}
		return { excerpt, texLine };
	}
	// No TeX error: fall back to tectonic's own "error: ..." footer (e.g.
	// killed processes, missing output files).
	const m2 = logText.match(/^error: .+$/m);
	if (m2) return { excerpt: logText.slice(-800).trim() };
	return null;
}

/**
 * Converts a wrapper-file line number (l.<N>) into a user line number within
 * the TikZ block. `headerLines` is the number of wrapper lines before the
 * user's source starts. Returns undefined if the reference points into the
 * wrapper preamble (nothing useful to show the user).
 */
export function toUserLine(texLine: number | undefined, headerLines: number): number | undefined {
	if (texLine == null) return undefined;
	const user = texLine - headerLines;
	return user > 0 ? user : undefined;
}
