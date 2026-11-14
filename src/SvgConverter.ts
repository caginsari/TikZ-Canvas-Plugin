// Converts a compiled PDF to SVG using the bundled muPDF `mutool` binary.
// Thin, synchronous-friendly wrapper that performs the subprocess call and
// returns a structured result (or a typed error) on any failure.

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Calls Node's `Timeout.unref()` when it exists. In Joplin's plugin window
 * (an Electron renderer) `setTimeout` is the browser one, which returns a
 * plain number without `.unref()` — so guard instead of assuming Node.
 */
export function unrefTimer(timer: unknown): void {
	const t = timer as { unref?: () => void };
	if (t && typeof t.unref === 'function') t.unref();
}

export class ConvertError extends Error {
	constructor(message: string, public readonly pdfPath: string) {
		super(message);
		this.name = 'ConvertError';
	}
}

export interface ConvertResult {
	/** Absolute path of the generated SVG file. */
	svgPath: string;
	/** Absolute path of the source PDF. */
	pdfPath: string;
	/** mutool's combined stdout/stderr (usually empty). */
	output: string;
}

export interface RunOptions {
	timeoutMs: number;
}

const ERR_PREFIX = 'TikZ Renderer: PDF-to-SVG conversion failed.' as const;

/**
 * Runs `mutool draw -q -F svg -o <svg> <pdf>` and resolves with the SVG path.
 */
export function convertPdfToSvg(mutoolPath: string, pdfPath: string, svgPath: string, options: RunOptions): Promise<ConvertResult> {
	return new Promise((resolve, reject) => {
		if (!fs.existsSync(mutoolPath)) {
			reject(new ConvertError(`${ERR_PREFIX} The mutool binary is missing (expected at ${mutoolPath}).`, pdfPath));
			return;
		}
		if (!fs.existsSync(pdfPath)) {
			reject(new ConvertError(`${ERR_PREFIX} The compiled PDF was not produced (${pdfPath}).`, pdfPath));
			return;
		}

		const proc = spawn(mutoolPath, ['draw', '-q', '-F', 'svg', '-o', svgPath, pdfPath], {
			cwd: path.dirname(pdfPath), // mutool only reads absolute paths; keep cwd near the work dir
		});

		let stdout = '';
		let stderr = '';
		let done = false;

		const timer = setTimeout(() => {
			if (done) return;
			done = true;
			proc.kill('SIGKILL');
			reject(new ConvertError(`${ERR_PREFIX} Timed out after ${options.timeoutMs}ms.`, pdfPath));
		}, options.timeoutMs);
		unrefTimer(timer);

		proc.stdout.on('data', (c) => { stdout += c; });
		proc.stderr.on('data', (c) => { stderr += c; });

		proc.on('error', (err) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			reject(new ConvertError(`${ERR_PREFIX} ${err.message}`, pdfPath));
		});

		proc.on('exit', (code) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			const output = (stdout + stderr).trim();
			if (code !== 0) {
				reject(new ConvertError(`${ERR_PREFIX} mutool exited with code ${code}.${output ? `\n${output}` : ''}`, pdfPath));
				return;
			}
			if (!fs.existsSync(svgPath)) {
				reject(new ConvertError(`${ERR_PREFIX} mutool exited 0 but produced no SVG file.`, pdfPath));
				return;
			}
			resolve({ svgPath, pdfPath, output });
		});
	});
}