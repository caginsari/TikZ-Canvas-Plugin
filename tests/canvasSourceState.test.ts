import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry } from './canvasHarness';

// -------------------------------------------------------------------------------
// Empty-canvas source-panel behavior (improvements 1a/1b).
// At first start the Source panel shows the empty hint — never the ~150-line
// auto-generated preamble. Committing an unmodified/untouched empty source is
// a graceful no-op, not an error.
// -------------------------------------------------------------------------------

type El = any;

describe('source panel — empty canvas state', () => {
	it('shows the empty hint at start, no-op empty commit, then real source once content exists', async () => {
		await bootView();
		const sourceView = registry['sourceView'] as El;
		const stOk = registry['stOk'] as El;

		// Empty canvas: the panel shows the hint, never the generated preamble.
		expect(sourceView.innerHTML).toContain('source-empty');
		expect(sourceView.innerHTML).not.toContain('srcline');
		expect(exportedModel().nodes).toHaveLength(0);

		// Committing the untouched empty source is a graceful no-op.
		fire(registry['srcEditBtn'] as El, 'click', {});
		const ta = registry['sourceEdit'] as El;
		expect(ta).toBeTruthy();
		expect(ta.value).toContain('\\begin{tikzpicture}');
		fire(ta, 'keydown', { key: 'Enter', ctrlKey: true, stopPropagation: () => {}, preventDefault: () => {} });
		expect(stOk.textContent).toBe('✓ OK');
		const editorSibs = sourceView.parentNode.children.filter((c: any) => c.id === 'sourceEdit');
		expect(editorSibs).toHaveLength(0); // editor closed
		expect(exportedModel().nodes).toHaveLength(0);

		// Adding an element reveals the real generated source.
		fire(registry['canvasWrap'] as El, 'drop', {
			clientX: 600, clientY: 350,
			dataTransfer: { getData: () => 'firewall' },
		});
		expect(exportedModel().nodes).toHaveLength(1);
		expect(sourceView.innerHTML).toContain('srcline');
		expect(sourceView.innerHTML).not.toContain('source-empty');
	});
	it('the TikZ export button is wired to the same copy flow', async () => {
		await bootView();
		const stHint = registry['stHint'] as El;
		fire(registry['exportTikzBtn'] as El, 'click', {});
		// The copy handler either succeeds or falls back to a hint — either way
		// it must leave a status message, never a crash.
		expect(String(stHint.textContent || '').length).toBeGreaterThan(0);
	});
});
