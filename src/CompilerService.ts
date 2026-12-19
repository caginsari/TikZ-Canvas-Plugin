// CompilerService: compiles a TikZ source block to PDF with the bundled
// Tectonic binary, converts it to SVG with mutool, and reports structured,
// user-friendly errors (mapping TeX log line numbers back to the code block).
//
// Security model (see toolchain.md): Tectonic already disables shell escape
// by default and we add `--untrusted`; we also run it with a restricted PATH
// (only the bundled bin dir) and cwd set to a throwaway temp dir, so a
// malicious document cannot reach the user's tools. Compiling the user's own
// notes is the intended (and documented) threat model.

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { spawn } from 'child_process';
import { convertPdfToSvg, ConvertError, toolBin, unrefTimer } from './SvgConverter';
import { parseTectonicLog, toUserLine } from './logParser';
import { CANVAS_MODEL_PREFIX } from './tikzGen';

export class CompileError extends Error {
	constructor(
		message: string,
		public readonly kind: 'missing-binary' | 'compile' | 'timeout' | 'io' = 'compile',
	) {
		super(message);
		this.name = 'CompileError';
	}
}

export interface RenderSettings {
	/** Extra `\usepackage{...}` lines (one per element). */
	extraPackages: string[];
	/** Raw preamble lines inserted before `\begin{document}`. */
	fixedPreamble: string;
	timeoutSec: number;
	/** v0.8.1 icon rendering mode: 'color' (inline SVG CSS, 600 dpi) or 'bw'
	 *  (strip CSS → old solid-black look, 300 dpi). Absent = 'color'. */
	iconRenderMode?: string;
}

export interface RenderResult {
	svgPath: string;
	pdfPath: string;
	logText: string;
	/** Timing data for progress reporting. */
	elapsedMs: number;
}

/** Registry of created temp dirs, for the startup stale-dir sweep. */
export const managedTempDirs: string[] = [];

/** Root directory for render work dirs (created on first use). */
export function tempRoot(): string {
	const base = path.join(os.tmpdir(), 'joplin-tikz-render');
	fs.mkdirSync(base, { recursive: true });
	return base;
}

/**
 * The platform-arch key used for the bundled binary directory
 * (`bin/<platformKey>/` inside the plugin installation dir).
 *
 * NOTE: this must NOT be resolved relative to `__dirname` — Joplin copies the
 * plugin's index.js to a temp dir and runs it from there (see
 * PluginRunner.ts), so `__dirname` does not point at the plugin's files.
 * Callers must resolve the base via `joplin.plugins.installationDir()`.
 */
export function platformKey(): string {
	const plat = process.platform === 'win32' ? 'win32' : process.platform;
	const arch = process.arch === 'x64' ? 'x64' : process.arch === 'arm64' ? 'arm64' : process.arch;
	return `${plat}-${arch}`;
}

/**
 * Makes a bundled binary executable. The build/archive process can strip the
 * executable bit, and it varies by OS how Joplin extracts the .jpl, so we
 * explicitly chmod on unix before the first spawn. No-op on Windows (the
 * concept doesn't apply there).
 */
export function ensureExecutable(binPath: string): void {
	if (process.platform === 'win32') return;
	try {
		fs.chmodSync(binPath, 0o755);
	} catch {
		// Best-effort; if chmod fails the spawn below will surface a clear error.
	}
}

/**
 * Wraps the user's TikZ source in a standalone document. Returns the number
 * of wrapper lines that precede the user's source (the `header`).
 */
export function buildWrapper(source: string, settings: RenderSettings): { tex: string; headerLines: number } {
	const header: string[] = [
		'\\documentclass[border=4pt]{standalone}',
		'\\usepackage{tikz}',
		// graphicx: imported-SVG icons are rasterized to PNG and embedded via
		// \includegraphics (phase 9b). Unused packages cost nothing at compile.
		'\\usepackage{graphicx}',
	];
	// Canvas-generated diagrams get a sans-serif document font: the canvas view
	// draws labels in the UI sans face, while LaTeX's default (Latin Modern
	// Roman) read as "looks different" next to it (user report 2026-12-13).
	// Gated on the embedded model comment so hand-written TikZ blocks keep the
	// document default they were written against — and on the v0.8.1 icon mode:
	// 'bw' restores the FULL old look, including the old Latin Modern Roman font.
	if (source.includes(CANVAS_MODEL_PREFIX) && settings.iconRenderMode !== 'bw') {
		// v0.9.9: scientific figures (model kind 'sci') keep the Roman family —
		// Latin Modern serif, the paper-figure look — instead of the canvas sans.
		const sciKind = /"kind"\s*:\s*"sci"/.test(source);
		header.push('\\usepackage{lmodern}');
		if (!sciKind) header.push('\\renewcommand{\\familydefault}{\\sfdefault}');
	}
	// amsmath/amssymb: equation labels are emitted verbatim as $$...$$ and
	// routinely contain \frac/\dfrac/\sqrt etc. Without amsmath the kernel has
	// no working \frac and the WHOLE figure dies with "Missing $ inserted"
	// (user report 2026-12-18: "the rectangle didn't even get rendered" — one
	// bad math node killed every other element). amssymb covers \mathbb etc.
	// Loading twice is harmless, so this also forgives hand-written blocks that
	// list amsmath in extraPackages. Gated on the canvas model comment so
	// hand-written TikZ keeps its exact old preamble unless it asks for more.
	if (source.includes(CANVAS_MODEL_PREFIX)) {
		header.push('\\usepackage{amsmath}', '\\usepackage{amssymb}');
	}
	for (const pkg of settings.extraPackages) {
		const trimmed = pkg.trim();
		if (trimmed) header.push(trimmed.startsWith('\\') ? trimmed : `\\usepackage{${trimmed}}`);
	}
	for (const line of settings.fixedPreamble.split('\n')) {
		const t = line.trim();
		if (t) header.push(t);
	}
	// v0.9.5 parity (measured with tectonic): a `\usetikzlibrary{…}` line inside
	// the DOCUMENT BODY leaks ~1 cm per library into the picture's bounding box —
	// the standalone page got ~2 cm of empty space on the left for
	// shapes.geometric + shapes.symbols, shifting the rendered image right vs the
	// canvas. Hoist every \usetikzlibrary line into the PREAMBLE (before
	// \begin{document}); the body keeps blank lines so line numbers in log
	// messages stay aligned with the user's source.
	const libLines: string[] = [];
	const bodySource = source.replace(/^[ \t]*\\usetikzlibrary\{[^}]*\}[ \t]*$/gm, (line) => {
		const t = line.trim();
		if (libLines.indexOf(t) === -1) libLines.push(t);
		return '';
	});
	for (const lib of libLines) header.push(lib);
	header.push('\\begin{document}');
	const headerLines = header.length;
	const footer = ['\\end{document}'];
	return { tex: [...header, bodySource, ...footer].join('\n'), headerLines };
}

/**
 * Removes stale temp dirs from previous sessions/processes (older than
 * `maxAgeMs`, default 1 hour).
 */
/**
 * Bug-hunt cycle 2 (B5): an export used to silently overwrite a previous file
 * with the same slug. Walk -2, -3, … until the name is free so every export
 * survives on disk.
 */
export function nextAvailablePath(target: string): string {
	if (!fs.existsSync(target)) return target;
	const ext = path.extname(target);
	const base = target.slice(0, target.length - ext.length);
	let n = 2;
	let candidate = `${base}-${n}${ext}`;
	while (fs.existsSync(candidate)) { n += 1; candidate = `${base}-${n}${ext}`; }
	return candidate;
}

export function sweepStaleTempDirs(maxAgeMs = 60 * 60 * 1000): void {
	let base: string;
	try {
		base = tempRoot();
	} catch {
		return; // tmpdir unavailable; nothing to do
	}
	const now = Date.now();
	for (const entry of fs.readdirSync(base)) {
		const full = path.join(base, entry);
		try {
			const st = fs.statSync(full);
			if (st.isDirectory() && now - st.mtimeMs > maxAgeMs) {
				fs.rmSync(full, { recursive: true, force: true });
			}
		} catch {
			// ignore files or unremovable entries
		}
	}
}

export class CompilerService {
	private queue: Promise<unknown> = Promise.resolve();

	/**
	 * @param binDir directory containing the `tectonic` and `mutool` binaries
	 * for this platform — resolve it from `joplin.plugins.installationDir()`,
	 * never from `__dirname` (which points at Joplin's temp dir at runtime).
	 */
	constructor(public readonly binDir: string) {}

	/**
	 * Serializes all renders behind a single-flight promise chain so that a
	 * burst of requests never runs multiple heavy Tectonic processes at once.
	 */
	/**
	 * `files` are extra assets (e.g. rasterized imported icons) staged into the
	 * compile directory so \includegraphics can resolve them by bare name.
	 */
	render(source: string, settings: RenderSettings, files?: { name: string; data: Buffer }[]): Promise<RenderResult> {
		const job = this.queue.then(() => this.renderNow(source, settings, files));
		this.queue = job.catch(() => undefined); // never let one failure poison the chain
		return job;
	}

	private async renderNow(source: string, settings: RenderSettings, files?: { name: string; data: Buffer }[]): Promise<RenderResult> {
		// Callers may omit assets (prewarm, library previews, asset-less notes).
		// Normalise once so every loop below can iterate unconditionally.
		const assets = files ?? [];
		const binariesOk = ['tectonic', 'mutool'].every((name) => {
			const bin = path.join(this.binDir, process.platform === 'win32' ? `${name}.exe` : name);
			return fs.existsSync(bin);
		});
		if (!binariesOk) {
			throw new CompileError(
				`TikZ Renderer: bundled Tectonic/mutool binaries are missing for this platform (looked in ${this.binDir}). ` +
					'Install a platform-matched build (see README).',
				'missing-binary',
			);
		}
		// Ensure the bundled binaries are executable (the .jpl build/extraction
		// may strip the exec bit). Safe to call on every render.
		ensureExecutable(toolBin(this.binDir, 'tectonic'));
		ensureExecutable(toolBin(this.binDir, 'mutool'));

		const workDir = fs.mkdtempSync(path.join(tempRoot(), 'render-'));
		managedTempDirs.push(workDir);
		const start = Date.now();

		// Stage pre-rasterized assets (imported icons) so \includegraphics finds
		// them. basename() guards against any path component in `name`.
		if (files && files.length > 0) {
			for (const f of files) {
				const dest = path.join(workDir, path.basename(f.name));
				fs.writeFileSync(dest, f.data);
				// Verify on disk before handing off to Tectonic: a Windows user
				// report (v0.3.1) showed XeTeX failing with "Unable to load
				// picture or PDF file" — if the write ever silently no-ops, we
				// want that named here instead of buried in a TeX transcript.
				const st = fs.statSync(dest);
				if (!st.isFile() || st.size === 0) {
					throw new CompileError(
						`TikZ Renderer: staged asset ${path.basename(f.name)} is missing or empty after write (${dest}).`,
						'missing-binary',
					);
				}
			}
		}

		const { tex, headerLines } = buildWrapper(source, settings);
		// Windows hardening: rewrite bare-name \includegraphics{asset.png} to the
		// absolute staged path (forward slashes). XeTeX under Tectonic's sandbox
		// failed to resolve cwd-relative pictures on win32 even with TEXINPUTS set;
		// an absolute name removes search-order/cwd from the equation entirely.
		let texOut = tex;
		for (const f of assets) {
			const base = path.basename(f.name);
			const abs = path.join(workDir, base).split(path.sep).join('/');
			const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			texOut = texOut.replace(
				new RegExp(`(\\\\includegraphics(?:\\[[^\\]]*\\])?\\{)${esc}(\\})`, 'g'),
				(_m, p1: string, p2: string) => p1 + abs + p2,
			);
		}
		const mainTex = path.join(workDir, 'main.tex');
		fs.writeFileSync(mainTex, texOut, 'utf8');
		// Support diagnostics embedded in failure messages (screenshot = ground truth).
		const diag = `\n[diag] work=${workDir} staged=[${assets.map((f) => `${path.basename(f.name)}:${f.data.length}B`).join(', ')}] bin=${this.binDir}`;

		// Re-verify staged assets immediately before spawn. On managed machines EDR/
		// AV can lock or quarantine a freshly-written file in the window between our
		// write and XeTeX's read; naming it here beats an opaque TeX transcript line
		// (renderNote's degrade-and-retry also keys off this message).
		for (const f of assets) {
			const dest = path.join(workDir, path.basename(f.name));
			let ok = false;
			try {
				const st = fs.statSync(dest);
				ok = st.isFile() && st.size > 0;
			} catch {
				ok = false;
			}
			if (!ok) {
				throw new CompileError(
					`TikZ Renderer: staged asset ${path.basename(f.name)} disappeared before compile (${dest}) — security software may have removed or locked it.`,
					'io',
				);
			}
		}

		try {
			await this.runTectonic(mainTex, workDir, headerLines, settings.timeoutSec);
			const pdfPath = path.join(workDir, 'main.pdf');
			if (!fs.existsSync(pdfPath)) {
				const logText = safeRead(path.join(workDir, 'main.log'));
				// Re-check staged assets at failure time: if a file vanished between
				// staging and compile (e.g. AV quarantine), the transcript alone hides it.
				const present = assets
					.map((f) => `${path.basename(f.name)}:${fs.existsSync(path.join(workDir, f.name)) ? 'present' : 'MISSING'}`)
					.join(' ');
				throw new CompileError(
					'TikZ Renderer: Tectonic produced no PDF. ' + humanizeLog(logText, headerLines) + diag + `\n[diag2] at-failure: ${present || '(no assets)'}`,
					'compile',
				);
			}
			const svgPath = path.join(workDir, 'render.svg');
			await convertPdfToSvg(toolBin(this.binDir, 'mutool'), pdfPath, svgPath, {
				timeoutMs: 30_000,
			});
			return { svgPath, pdfPath, logText: safeRead(path.join(workDir, 'main.log')), elapsedMs: Date.now() - start };
		} catch (err) {
			// Attach staging diagnostics to ANY compile error that lacks them (e.g. a
			// non-zero Tectonic exit): the dialog screenshot is then ground truth —
			// work dir, staged names+sizes, and whether the files were still on disk
			// when we looked (AV/EDR quarantine shows up as MISSING).
			if (err instanceof CompileError && !err.message.includes('[diag]')) {
				const present = assets
					.map((f) => `${path.basename(f.name)}:${fs.existsSync(path.join(workDir, f.name)) ? 'present' : 'MISSING'}`)
					.join(' ');
				err.message += diag + `\n[diag2] at-failure: ${present || '(no assets)'}`;
			}
			if (err instanceof ConvertError || err instanceof CompileError) throw err;
			throw new CompileError(`TikZ Renderer: unexpected failure: ${(err as Error).message}${diag}`);
		} finally {
			if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true }); // guard
			// Keep the workDir alive for ephemeral SVG reads by the caller, but
			// schedule its removal shortly after (the stale sweep catches stragglers).
			const cleanup = setTimeout(() => {
				fs.rmSync(workDir, { recursive: true, force: true });
				const idx = managedTempDirs.indexOf(workDir);
				if (idx >= 0) managedTempDirs.splice(idx, 1);
			}, 60_000);
			unrefTimer(cleanup);
		}
	}

	private runTectonic(mainTex: string, workDir: string, headerLines: number, timeoutSec: number): Promise<void> {
		return new Promise((resolve, reject) => {
			const tectonicPath = path.join(this.binDir, process.platform === 'win32' ? 'tectonic.exe' : 'tectonic');
			const processEnv: NodeJS.ProcessEnv = {
				...process.env,
				PATH: this.binDir, // restricted: only the bundled bin dir
				// kpathsea search path for \includegraphics: point it at the work
				// dir explicitly (trailing delimiter = directory entry). Windows
				// user report v0.3.1: XeTeX could not load a staged PNG that was
				// verifiably present in cwd; TEXINPUTS removes any dependence on
				// how the engine resolves relative paths there.
				TEXINPUTS: `${workDir}${path.delimiter}${process.env.TEXINPUTS ?? ''}`,
			};
			const proc = spawn(tectonicPath, ['--untrusted', 'main.tex', '-o', workDir], {
				cwd: workDir,
				env: processEnv,
			});

			let stderr = '';
			let done = false;
			const timer = setTimeout(() => {
				if (done) return;
				done = true;
				proc.kill('SIGKILL');
				reject(new CompileError(
					`TikZ Renderer: Tectonic timed out after ${timeoutSec}s. The document may hang (e.g. an unbounded \\foreach).`,
					'timeout',
				));
			}, timeoutSec * 1000);
			unrefTimer(timer);

			proc.stderr.on('data', (c) => { stderr += c; });
			proc.on('error', (err) => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				reject(new CompileError(`TikZ Renderer: failed to start Tectonic: ${err.message}`, 'io'));
			});
			proc.on('exit', (code) => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				if (code !== 0) {
					const logText = safeRead(path.join(workDir, 'main.log')) || stderr;
					reject(new CompileError(
						`TikZ Renderer: Tectonic exited with code ${code}.` + humanizeLog(logText, headerLines),
						'compile',
					));
				} else {
					resolve();
				}
			});
		});
	}
}

function safeRead(p: string): string {
	try {
		return fs.readFileSync(p, 'utf8');
	} catch {
		return '';
	}
}

/**
 * Turns a Tectonic/TeX log into a short user-facing hint with a mapped line
 * number. We recompute headerLines cheaply from a dummy wrapper (the header is
 * source-independent) so callers don't have to thread it through.
 */
function humanizeLog(logText: string, headerLines: number): string {
	if (!logText) return ' No error details were produced.';
	const parsed = parseTectonicLog(logText);
	if (!parsed) return ' No parseable error was found in Tectonic\'s log.';
	const userLine = toUserLine(parsed.texLine, headerLines);
	const lineNote = userLine !== undefined ? ` (line ${userLine} of your TikZ block)` : '';
	return `\n${parsed.excerpt}${lineNote}`;
}