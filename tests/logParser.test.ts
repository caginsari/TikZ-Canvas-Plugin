import { describe, it, expect } from 'vitest';
import { parseTectonicLog, toUserLine } from '../src/logParser';

const SAMPLE_TEX_ERROR = [
	'This is XeTeX, Version 3.14159265 (Tectonic 0.17.0)',
	' \\(c) 2019-01-01',
	'Enter file name:',
	'Overfull \\hbox',
	'! Undefined control sequence.',
	'l.9 \\drqaw',
	'        (0,0) -- (1,1);',
	'? ',
	'! Emergency stop.',
	'<to be read again>',
	'l.6 \\draw',
	'No pages of output.',
	'',
].join('\n');

describe('parseTectonicLog', () => {
	it('extracts the first TeX error and its line number', () => {
		const parsed = parseTectonicLog(SAMPLE_TEX_ERROR)!;
		expect(parsed).not.toBeNull();
		expect(parsed.excerpt).toContain('! Undefined control sequence.');
		expect(parsed.excerpt).toContain('\\drqaw');
		expect(parsed.texLine).toBe(9);
	});

	it('returns null for an empty log', () => {
		expect(parseTectonicLog('')).toBeNull();
	});

	it('falls back to the tectonic error footer when no TeX error exists', () => {
		const log = 'some\nnoise\nerror: I could not open the file `main.tex`\nmore noise';
		const parsed = parseTectonicLog(log)!;
		expect(parsed).not.toBeNull();
		expect(parsed.excerpt).toContain('error: I could not open');
		expect(parsed.texLine).toBeUndefined();
	});

	it('returns null when nothing looks like an error', () => {
		expect(parseTectonicLog('No pages of output.\n(no errors)')).toBeNull();
	});
});

describe('toUserLine', () => {
	it('maps a wrapper line to a user block line', () => {
		expect(toUserLine(9, 5)).toBe(4);
	});
	it('returns undefined for wrapper-preamble lines', () => {
		expect(toUserLine(3, 5)).toBeUndefined();
		expect(toUserLine(5, 5)).toBeUndefined();
	});
	it('handles undefined input', () => {
		expect(toUserLine(undefined, 5)).toBeUndefined();
	});
});

describe('buildWrapper', () => {
	it('wraps source with a standalone header', async () => {
		const { buildWrapper } = await import('../src/CompilerService');
		const { tex, headerLines } = buildWrapper('\\draw (0,0);', {
			extraPackages: [],
			fixedPreamble: '',
			timeoutSec: 10,
		});
		expect(tex).toContain('\\documentclass[border=4pt]{standalone}');
		expect(tex).toContain('\\usepackage{tikz}');
		expect(tex).toContain('\\begin{document}');
		expect(tex).toContain('\\draw (0,0);');
		expect(tex).toContain('\\end{document}');
		expect(headerLines).toBeGreaterThan(0);
	});

	it('inserts extra packages and fixed preamble', async () => {
		const { buildWrapper } = await import('../src/CompilerService');
		const { tex } = buildWrapper('X', {
			extraPackages: ['pgfplots', '\\usepackage{fancyvrb}'],
			fixedPreamble: '\\newdimen\\foo',
			timeoutSec: 10,
		});
		expect(tex).toContain('\\usepackage{pgfplots}');
		expect(tex).toContain('\\usepackage{fancyvrb}');
		expect(tex).toContain('\\newdimen\\foo');
	});
});