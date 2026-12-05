import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry } from './canvasHarness';

// -------------------------------------------------------------------------------
// Reported bug (improvements, item 1c): changing a network node's color via
// the source block must work end to end. Drives the normal flow — drop a
// firewall, color it via the Inspector, edit the color inside the Source
// block, commit — and asserts the exported model keeps the new color.
// -------------------------------------------------------------------------------

type El = any;

describe('source-block color edit on a network node', () => {
	it('color from the Inspector survives a source-block edit', async () => {
		await bootView();

		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 600, clientY: 350,
			dataTransfer: { getData: () => 'firewall' },
		});
		expect(exportedModel().nodes[0].type).toBe('firewall');

		// Color it via the Inspector — the normal path — then read the generated source.
		const colorSel = registry['inspColor'] as El;
		colorSel.value = 'red';
		fire(colorSel, 'change', {});
		expect(exportedModel().nodes[0].textColor).toBe('red');
		const sourceText = () => (registry['sourceView'] as El).innerHTML.replace(/<[^>]*>/g, '');
		expect(sourceText()).toContain('text=red');

		// Edit the color inside the Source block (the reported failing path).
		fire(registry['srcEditBtn'] as El, 'click', {});
		const ta = registry['sourceEdit'] as El;
		expect(ta).toBeTruthy();
		expect(ta.value).toContain('text=red');
		ta.value = ta.value.replace(/text=red/, 'text=orange');

		fire(ta, 'keydown', { key: 'Enter', ctrlKey: true, stopPropagation: () => {}, preventDefault: () => {} });

		expect(exportedModel().nodes[0].textColor).toBe('orange');
		expect(sourceText()).toContain('text=orange');
		expect(registry['stOk'].textContent).toBe('✓ OK');
	});
});
