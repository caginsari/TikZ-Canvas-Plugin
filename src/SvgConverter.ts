// Converts a compiled PDF to SVG (or PNG) using the bundled muPDF `mutool` binary.
// Thin, synchronous-friendly wrapper that performs the subprocess call and
// returns a structured result (or a typed error) on any failure.

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Platform-aware path to a bundled toolchain binary: Windows needs the `.exe`
 * suffix. Every existsSync/spawn site for tectonic/mutool MUST go through this
 * helper — v0.3.0 shipped a bare `path.join(binDir, 'mutool')` in two places,
 * which on win32 reported "binary is missing" even though the .jpl contained
 * mutool.exe (user report, 2026-12-06).
 */
export function toolBin(binDir: string, base: 'tectonic' | 'mutool'): string {
	return path.join(binDir, process.platform === 'win32' ? `${base}.exe` : base);
}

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

export interface ImageResult {
	/** Absolute path of the generated image (.svg or .png). */
	outPath: string;
	/** Absolute path of the source PDF. */
	pdfPath: string;
	/** mutool's combined stdout/stderr (usually empty). */
	output: string;
}

export interface RunOptions {
	timeoutMs: number;
	/**
	 * Resolution of raster output in DPI. mutool defaults to a low 72 dpi
	 * (unreadable upscale) — 300 dpi is the standard print quality and what an
	 * export should use. Ignored for vector (svg) output.
	 */
	dpi?: number;
}

/**
 * Shared subprocess logic: `mutool draw -q -F <format> [-r <dpi>] -o <out> <pdf>`.
 * `format` is mutool's output-format shorthand ('svg' or 'png').
 */
function convertPdfToImage(
	mutoolPath: string,
	pdfPath: string,
	outPath: string,
	format: 'svg' | 'png',
	options: RunOptions,
): Promise<ImageResult> {
	const errPrefix = `TikZ Renderer: PDF-to-${format.toUpperCase()} conversion failed.`;
	return new Promise((resolve, reject) => {
		if (!fs.existsSync(mutoolPath)) {
			reject(new ConvertError(`${errPrefix} The mutool binary is missing (expected at ${mutoolPath}).`, pdfPath));
			return;
		}
		if (!fs.existsSync(pdfPath)) {
			reject(new ConvertError(`${errPrefix} The compiled PDF was not produced (${pdfPath}).`, pdfPath));
			return;
		}

		const args = ['draw', '-q', '-F', format];
		if (format === 'png') args.push('-r', String(options.dpi ?? 300)); // raster only; svg is vector
		args.push('-o', outPath, pdfPath);
		const proc = spawn(mutoolPath, args, {
			cwd: path.dirname(pdfPath), // mutool only reads absolute paths; keep cwd near the work dir
		});

		let stdout = '';
		let stderr = '';
		let done = false;

		const timer = setTimeout(() => {
			if (done) return;
			done = true;
			proc.kill('SIGKILL');
			reject(new ConvertError(`${errPrefix} Timed out after ${options.timeoutMs}ms.`, pdfPath));
		}, options.timeoutMs);
		unrefTimer(timer);

		proc.stdout.on('data', (c) => { stdout += c; });
		proc.stderr.on('data', (c) => { stderr += c; });

		proc.on('error', (err) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			reject(new ConvertError(`${errPrefix} ${err.message}`, pdfPath));
		});

		proc.on('exit', (code) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			const output = (stdout + stderr).trim();
			if (code !== 0) {
				reject(new ConvertError(`${errPrefix} mutool exited with code ${code}.${output ? `\n${output}` : ''}`, pdfPath));
				return;
			}
			if (!fs.existsSync(outPath)) {
				reject(new ConvertError(`${errPrefix} mutool exited 0 but produced no ${format.toUpperCase()} file.`, pdfPath));
				return;
			}
			resolve({ outPath, pdfPath, output });
		});
	});
}

/**
 * Runs `mutool draw -q -F svg -o <svg> <pdf>` and resolves with the SVG path.
 */
export function convertPdfToSvg(mutoolPath: string, pdfPath: string, svgPath: string, options: RunOptions): Promise<ImageResult> {
	return convertPdfToImage(mutoolPath, pdfPath, svgPath, 'svg', options);
}

/**
 * Runs `mutool draw -q -F png -o <png> <pdf>` and resolves with the PNG path.
 */
export function convertPdfToPng(mutoolPath: string, pdfPath: string, pngPath: string, options: RunOptions): Promise<ImageResult> {
	return convertPdfToImage(mutoolPath, pdfPath, pngPath, 'png', options);
}

/**
 * Rasterizes an SVG source string to a transparent PNG (phase 9b — imported
 * library icons embedded via \includegraphics). Uses mutool's SVG importer:
 *
 *   mutool convert -F png -o <base>%d.png -O resolution=<dpi>,alpha <in.svg>
 *
 * mutool appends a page number unless the output name contains %d, so we
 * convert to `<base>1.png` and rename it to the requested path. The input is
 * written next to the output (mutool reads absolute paths; keep cwd there).
 */
export function svgToPng(mutoolPath: string, svgSource: string, outPngPath: string, options: RunOptions): Promise<ImageResult> {
	const errPrefix = 'TikZ Renderer: SVG-to-PNG conversion failed.';
	return new Promise((resolve, reject) => {
		if (!fs.existsSync(mutoolPath)) {
			reject(new ConvertError(`${errPrefix} The mutool binary is missing (expected at ${mutoolPath}).`, outPngPath));
			return;
		}
		const dir = path.dirname(outPngPath);
		if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
		const svgPath = path.join(dir, `convert-input-${Date.now()}.svg`);
		fs.writeFileSync(svgPath, svgSource, 'utf8');

		const base = outPngPath.replace(/\.png$/i, '');
		const patternPng = `${base}%d.png`; // mutool page-number slot
		const actualPng = `${base}1.png`;   // single-page output name
		const dpi = options.dpi ?? 300;
		const proc = spawn(mutoolPath, ['convert', '-F', 'png', '-o', patternPng, '-O', `resolution=${dpi},alpha`, svgPath], {
			cwd: dir,
		});

		let stdout = '';
		let stderr = '';
		let done = false;
		const timer = setTimeout(() => {
			if (done) return;
			done = true;
			proc.kill('SIGKILL');
			fs.rmSync(svgPath, { force: true });
			reject(new ConvertError(`${errPrefix} Timed out after ${options.timeoutMs}ms.`, svgPath));
		}, options.timeoutMs);
		unrefTimer(timer);

		proc.stdout.on('data', (c) => { stdout += c; });
		proc.stderr.on('data', (c) => { stderr += c; });

		proc.on('error', (err) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			fs.rmSync(svgPath, { force: true });
			reject(new ConvertError(`${errPrefix} ${err.message}`, svgPath));
		});

		proc.on('exit', (code) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			const output = (stdout + stderr).trim();
			fs.rmSync(svgPath, { force: true });
			if (code !== 0) {
				reject(new ConvertError(`${errPrefix} mutool exited with code ${code}.${output ? `\n${output}` : ''}`, svgPath));
				return;
			}
			if (!fs.existsSync(actualPng)) {
				reject(new ConvertError(`${errPrefix} mutool exited 0 but produced no PNG file.`, svgPath));
				return;
			}
			try {
				fs.renameSync(actualPng, outPngPath);
			} catch (err) {
				reject(new ConvertError(`${errPrefix} ${err.message}`, svgPath));
				return;
			}
			resolve({ outPath: outPngPath, pdfPath: svgPath, output });
		});
	});
}
