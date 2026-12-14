// v0.8.1 rendering style: 'color' keeps the v0.8.0 look (artwork colours +
// sans label font); 'bw' restores the FULL old v0.7 look — solid-black icons
// (stripSvgCss, proven in svgInlineCss.test.ts) AND the old Latin Modern Roman
// document font (no \familydefault pin here).
import { describe, it, expect } from 'vitest';

const MODEL_SRC = '\\begin{tikzpicture}\n%% tikz-canvas:v1:{}\n\\end{tikzpicture}';
const HAND_SRC = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}';

describe('rendering style — font gating (v0.8.1)', () => {
	it('color mode pins the sans font for canvas-generated blocks', async () => {
		const { buildWrapper } = await import('../src/CompilerService');
		const { tex } = buildWrapper(MODEL_SRC, { extraPackages: [], fixedPreamble: '', timeoutSec: 10, iconRenderMode: 'color' });
		expect(tex).toContain('\\usepackage{lmodern}');
		expect(tex).toContain('\\renewcommand{\\familydefault}{\\sfdefault}');
	});

	it('an absent mode behaves as color (back-compat)', async () => {
		const { buildWrapper } = await import('../src/CompilerService');
		const { tex } = buildWrapper(MODEL_SRC, { extraPackages: [], fixedPreamble: '', timeoutSec: 10 });
		expect(tex).toContain('\\renewcommand{\\familydefault}{\\sfdefault}');
	});

	it('bw mode keeps the OLD Latin Modern Roman font (no pin)', async () => {
		const { buildWrapper } = await import('../src/CompilerService');
		const { tex } = buildWrapper(MODEL_SRC, { extraPackages: [], fixedPreamble: '', timeoutSec: 10, iconRenderMode: 'bw' });
		expect(tex).not.toContain('\\familydefault');
		expect(tex).not.toContain('lmodern');
	});

	it('hand-written blocks never get the font pin in any mode', async () => {
		const { buildWrapper } = await import('../src/CompilerService');
		for (const mode of ['color', 'bw']) {
			const { tex } = buildWrapper(HAND_SRC, { extraPackages: [], fixedPreamble: '', timeoutSec: 10, iconRenderMode: mode });
			expect(tex).not.toContain('\\familydefault');
		}
	});
});
