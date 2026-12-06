// Regression guard for the v0.3.0 Windows bug: two call sites passed a bare
// 'mutool' to the converter, so on win32 the plugin reported "binary is
// missing" even though the .jpl contained mutool.exe (user report 2026-12-06).
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { toolBin } from '../src/SvgConverter';

const realPlatform = process.platform;
function stubPlatform(p: string) {
	Object.defineProperty(process, 'platform', { value: p, configurable: true });
}
afterEach(() => stubPlatform(realPlatform));

describe('toolBin (win32 .exe suffix)', () => {
	it('appends .exe on win32 for both binaries', () => {
		stubPlatform('win32');
		expect(toolBin('C:\\bin\\win32-x64', 'mutool')).toBe(path.join('C:\\bin\\win32-x64', 'mutool.exe'));
		expect(toolBin('/b', 'tectonic')).toBe('/b/tectonic.exe');
	});

	it('leaves names untouched on unix platforms', () => {
		stubPlatform('linux');
		expect(toolBin('/b', 'mutool')).toBe('/b/mutool');
		stubPlatform('darwin');
		expect(toolBin('/b', 'tectonic')).toBe('/b/tectonic');
	});

	it('every converter call site in src/ routes through toolBin()', () => {
		for (const f of ['src/CompilerService.ts', 'src/index.ts']) {
			const lines = fs.readFileSync(path.join(__dirname, '..', f), 'utf8').split('\n');
			for (const line of lines) {
				if (/convertPdfToSvg\(|convertPdfToPng\(|svgToPng\(/.test(line)) {
					expect(line, `${f}: ${line.trim()}`).toContain('toolBin(');
				}
			}
		}
	});
});
