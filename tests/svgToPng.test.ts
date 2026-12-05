import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { svgToPng } from '../src/SvgConverter';

const MUTOOL = path.join(
	__dirname, '..', 'src', 'bin', `${process.platform}-${process.arch}`,
	process.platform === 'win32' ? 'mutool.exe' : 'mutool',
);
const mutoolExists = fs.existsSync(MUTOOL);

// Real-toolchain test: skipped when the platform binary is not bundled.
(mutoolExists ? describe : describe.skip)('svgToPng (bundled mutool)', () => {
	it('rasterizes an SVG source string into a real PNG file', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgtopng-'));
		try {
			const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">' +
				'<rect width="40" height="20" fill="#ff0000"/></svg>';
			const out = path.join(dir, 'icon.png');
			await svgToPng(MUTOOL, svg, out, { timeoutMs: 15_000, dpi: 300 });
			const buf = fs.readFileSync(out);
			// PNG magic number
			expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
			expect(buf.length).toBeGreaterThan(100);
			// The scratch input SVG is cleaned up.
			expect(fs.readdirSync(dir)).toEqual(['icon.png']);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('rejects with a ConvertError when the SVG source is garbage', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgtopng-'));
		try {
			await expect(
				svgToPng(MUTOOL, 'this is not svg <<<', path.join(dir, 'bad.png'), { timeoutMs: 15_000, dpi: 300 }),
			).rejects.toThrow(/SVG-to-PNG/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('rejects when the mutool binary is missing', async () => {
		await expect(
			svgToPng('/nonexistent/mutool', '<svg/>', path.join(os.tmpdir(), 'x.png'), { timeoutMs: 15_000, dpi: 300 }),
		).rejects.toThrow(/missing/);
	});
});
