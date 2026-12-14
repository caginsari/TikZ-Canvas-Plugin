// v0.8.0 render-colour fix: MuPDF ignores CSS class rules inside <style>
// blocks, so library icons (Fortinet & co., colours carried as .cls-N rules)
// rasterised pure black. inlineSvgCss() must fold those rules into style="…"
// attributes BEFORE svgToPng runs — these tests pin both the string transform
// and, with the bundled mutool, the actual pixel colour of the raster.
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { inlineSvgCss, stripSvgCss } from '../src/tikzGen';
import { svgToPng } from '../src/SvgConverter';

const MUTOOL = path.join(
	__dirname, '..', 'src', 'bin', `${process.platform}-${process.arch}`,
	process.platform === 'win32' ? 'mutool.exe' : 'mutool',
);
const mutoolExists = fs.existsSync(MUTOOL);

/** Minimal PNG decoder (RGBA/RGB, 8-bit) — enough to sample pixels in tests. */
function decodePng(buf: Buffer): { w: number; h: number; ch: number; px: Buffer } {
	let pos = 8;
	let idat = Buffer.alloc(0);
	let w = 0, h = 0, ct = 6;
	while (pos < buf.length) {
		const ln = buf.readUInt32BE(pos);
		const typ = buf.toString('latin1', pos + 4, pos + 8);
		const data = buf.subarray(pos + 8, pos + 8 + ln);
		if (typ === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; }
		else if (typ === 'IDAT') idat = Buffer.concat([idat, data]);
		pos += 12 + ln;
	}
	const ch = ct === 6 ? 4 : ct === 2 ? 3 : ct === 4 ? 2 : 1;
	const raw = zlib.inflateSync(idat);
	const stride = w * ch;
	const out = Buffer.alloc(h * stride);
	let p = 0;
	for (let y = 0; y < h; y++) {
		const f = raw[p++];
		const line = Buffer.from(raw.subarray(p, p + stride)); p += stride;
		const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
		for (let i = 0; i < stride; i++) {
			const a = i >= ch ? line[i - ch] : 0;
			const b = prev[i];
			const c = i >= ch ? prev[i - ch] : 0;
			let v = line[i];
			if (f === 1) v += a;
			else if (f === 2) v += b;
			else if (f === 3) v += Math.floor((a + b) / 2);
			else if (f === 4) {
				const pp = a + b - c;
				const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[i] = v & 255;
		}
		line.copy(out, y * stride);
	}
	return { w, h, ch, px: out };
}

/** True when every sampled opaque pixel is black — the pre-fix symptom. */
function isAllBlack(img: { w: number; h: number; ch: number; px: Buffer }): boolean {
	for (let i = 0; i < img.px.length; i += img.ch * 13) {
		const a = img.ch === 4 ? img.px[i + 3] : 255;
		if (a > 40 && (img.px[i] > 8 || img.px[i + 1] > 8 || img.px[i + 2] > 8)) return false;
	}
	return true;
}

describe('inlineSvgCss', () => {
	it('folds class rules into style attributes and drops the <style> block', () => {
		const src = '<svg xmlns="http://www.w3.org/2000/svg"><defs><style>.cls-1{fill:#464646;}.cls-2{fill:#d9291c;}</style></defs>' +
			'<path class="cls-2" d="M0 0h10v10z"/><rect class="cls-1" width="5" height="5"/></svg>';
		const out = inlineSvgCss(src);
		expect(out).not.toContain('<style');
		expect(out).toContain('style="fill:#d9291c;"');
		expect(out).toContain('style="fill:#464646;"');
	});

	it('handles grouped selector lists and multiple classes on one element', () => {
		const src = '<svg><style>.a,.b{stroke-width:0px}.b{fill:red}</style>' +
			'<path class="a b" d="M0 0"/><circle class="a" r="1"/></svg>';
		const out = inlineSvgCss(src);
		expect(out).toContain('style="stroke-width:0px;fill:red"');
		expect(out).toContain('style="stroke-width:0px"');
	});

	it('supports element and id selectors, skips exotic ones', () => {
		const src = '<svg><style>path{fill:blue}#solo{stroke:green}.x:hover{fill:pink}>div path{fill:orange}</style>' +
			'<path id="solo" d="M0 0"/></svg>';
		const out = inlineSvgCss(src);
		expect(out).toContain('style="fill:blue;stroke:green"');
		expect(out).not.toContain('pink');
		expect(out).not.toContain('orange');
	});

	it('keeps an existing inline style winning over inlined rules', () => {
		const src = '<svg><style>.c{fill:red}</style><rect class="c" style="fill:lime"/></svg>';
		const out = inlineSvgCss(src);
		expect(out).toContain('style="fill:red;fill:lime"');
	});

	it('passes documents without <style> through byte-identical', () => {
		const src = '<svg><rect fill="#f00"/></svg>';
		expect(inlineSvgCss(src)).toBe(src);
		expect(inlineSvgCss('')).toBe('');
	});
});

describe('stripSvgCss (v0.8.1 B&W mode)', () => {
	it('removes <style> blocks but keeps the markup and classes', () => {
		const src = '<svg><defs><style>.a{fill:red}.b{stroke:blue}</style></defs><path class="a b" d="M0 0h9v9z"/></svg>';
		const out = stripSvgCss(src);
		expect(out).not.toContain('<style');
		expect(out).toContain('class="a b"');
		expect(out).toContain('d="M0 0h9v9z"');
	});
	it('passes documents without <style> through byte-identical', () => {
		const src = '<svg><rect fill="#000"/></svg>';
		expect(stripSvgCss(src)).toBe(src);
		expect(stripSvgCss('')).toBe('');
	});
});

(mutoolExists ? describe : describe.skip)('inlineSvgCss end-to-end (bundled mutool)', () => {
	const classStyled = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192">' +
		'<defs><style>.cls-1{fill:#464646;}.cls-2{fill:#d9291c;}</style></defs>' +
		'<path class="cls-2" d="M96 20 L170 170 H22 Z"/></svg>';

	it('the raw class-styled SVG rasterises BLACK (pins the pre-fix bug)', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inlinecss-'));
		try {
			const out = path.join(dir, 'raw.png');
			await svgToPng(MUTOOL, classStyled, out, { timeoutMs: 15_000, dpi: 72 });
			expect(isAllBlack(decodePng(fs.readFileSync(out)))).toBe(true);
		} finally { fs.rmSync(dir, { recursive: true, force: true }); }
	});

	it('the inlined SVG rasterises with the declared red', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inlinecss-'));
		try {
			const out = path.join(dir, 'inlined.png');
			await svgToPng(MUTOOL, inlineSvgCss(classStyled), out, { timeoutMs: 15_000, dpi: 72 });
			const img = decodePng(fs.readFileSync(out));
			expect(isAllBlack(img)).toBe(false);
			// The flame-red #d9291c must appear among the opaque pixels.
			let foundRed = false;
			for (let i = 0; i < img.px.length; i += img.ch) {
				const a = img.ch === 4 ? img.px[i + 3] : 255;
				if (a > 200 && Math.abs(img.px[i] - 0xd9) < 12 && Math.abs(img.px[i + 1] - 0x29) < 12 && Math.abs(img.px[i + 2] - 0x1c) < 12) { foundRed = true; break; }
			}
			expect(foundRed).toBe(true);
		} finally { fs.rmSync(dir, { recursive: true, force: true }); }
	});

	it('the stripped Fortinet flame rasterises SOLID BLACK (the old B&W look, v0.8.1)', async () => {
		// Same artwork as the colour test below; stripSvgCss removes the class
		// rules so MuPDF falls back to its default black fill — byte-for-byte the
		// pre-v0.8.0 rendering the user asked to keep as an option.
		const src = '<?xml version="1.0" encoding="UTF-8"?><svg id="Security_Networking" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><defs><style>.cls-1{fill:#464646;}.cls-1,.cls-2{stroke-width:0px;}.cls-2{fill:#d9291c;}</style></defs><path class="cls-2" d="m122.13,117.7c-.73,2.43-1.78,4.53-3.01,6.34-5.7,8.3-15.31,10.49-15.31,10.49,0,0,5.93-4.74,8.8-12.81.45-1.25.83-2.59,1.09-4.01.28-1.5.44-3.07.44-4.73,0 0 .1-4.6-1.3-8.2z"/><path class="cls-1" d="m90,178.01c-41.91,0-76.01-34.1-76.01-76.01S48.09,26.01,89.99,25.99c.53,0,1.04.21,1.41.59.38.38.59.88.59,1.41v72h72.01c1.1,0,2,.9,2,2,0,41.91-34.09,76.01-76,76.01Z"/></svg>';
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inlinecss-'));
		try {
			const out = path.join(dir, 'bw.png');
			await svgToPng(MUTOOL, stripSvgCss(src), out, { timeoutMs: 15_000, dpi: 300 });
			expect(isAllBlack(decodePng(fs.readFileSync(out)))).toBe(true);
		} finally { fs.rmSync(dir, { recursive: true, force: true }); }
	});

	it('the real Fortinet flame icon from the user library rasterises coloured', async () => {
		// Verbatim shape of the reported icon: colours live only in <style> classes.
		const src = '<?xml version="1.0" encoding="UTF-8"?><svg id="Security_Networking" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 192 192"><defs><style>.cls-1{fill:#464646;}.cls-1,.cls-2{stroke-width:0px;}.cls-2{fill:#d9291c;}</style></defs><path class="cls-2" d="m122.13,117.7c-.73,2.43-1.78,4.53-3.01,6.34-5.7,8.3-15.31,10.49-15.31,10.49,0,0,5.93-4.74,8.8-12.81.45-1.25.83-2.59,1.09-4.01.28-1.5.44-3.07.44-4.73,0 0 .1-4.6-1.3-8.2z"/><path class="cls-1" d="m90,178.01c-41.91,0-76.01-34.1-76.01-76.01S48.09,26.01,89.99,25.99c.53,0,1.04.21,1.41.59.38.38.59.88.59,1.41v72h72.01c1.1,0,2,.9,2,2,0,41.91-34.09,76.01-76,76.01Z"/></svg>';
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inlinecss-'));
		try {
			const out = path.join(dir, 'fortinet.png');
			await svgToPng(MUTOOL, inlineSvgCss(src), out, { timeoutMs: 15_000, dpi: 72 });
			const img = decodePng(fs.readFileSync(out));
			expect(isAllBlack(img)).toBe(false);
		} finally { fs.rmSync(dir, { recursive: true, force: true }); }
	});
});