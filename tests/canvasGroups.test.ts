import { describe, it, expect } from 'vitest';
import { bootView, exportedModel, fire, registry } from './canvasHarness';

// v0.8.0 grouping: right-click ▸ Group on a multi-selection; a plain click on a
// member then selects the whole group; the menu offers Clone / Export / Ungroup.
type El = any;

const INIT = { figures: [{ label: 'Fig 1', hadModel: false, model: { nodes: [], edges: [] } }], initialTab: 0 };

function flush(): Promise<void> { return new Promise((r) => setTimeout(r, 0)); }

function dropNode(type: string, clientX: number, clientY: number): void {
	fire(registry['canvasWrap'], 'drop', { clientX, clientY, dataTransfer: { getData: () => type } });
}

function nodeLayer(): El {
	const svg = registry['canvas'] as El;
	const viewport = svg.children.find((c: El) => c._attrs && c._attrs.id === 'viewport');
	return viewport.children.find((c: El) => c._attrs && c._attrs.id === 'nodes');
}

function nodeEl(id: string): El {
	return nodeLayer().children.find((c: El) => c.dataset && c.dataset.id === id);
}

function ctxItems(): El[] {
	const m = registry['ctxMenu'] as El;
	return m ? m.children.slice() : [];
}

function clickCtx(label: string): void {
	const b = ctxItems().find((c) => c.textContent === label);
	expect(b, 'ctx item ' + label).toBeTruthy();
	fire(b, 'click', {});
}

describe('grouping (v0.8.0)', () => {
	it('right-click ▸ Group ties a multi-selection together; member click selects the group; clone/export follow', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		const msgs: any[] = [];
		(globalThis as any).window.webviewApi = {
			postMessage: async (msg: any) => { if (msg.type === 'tikzCanvas:exportImage') msgs.push(msg); return { ok: true, filePath: '/tmp/g.svg' }; },
		};
		await bootView();
		await flush();

		dropNode('router', 450, 350);
		dropNode('box', 750, 350);
		const ids = exportedModel().nodes.map((n: any) => n.id);
		expect(ids).toHaveLength(2);

		// The last drop leaves n1 as primary; one ctrl+click adds n0 → multi.
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350, ctrlKey: true });
		expect(registry['stSel']!.textContent).toBe('Sel: 2');

		// Right-click → menu with Group. The menu element must carry its .ctx-menu
		// class — without it the whole menu renders unstyled and "nothing happens"
		// in real Joplin (v0.8.1 fix).
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		expect((registry['ctxMenu'] as El)._classes.has('ctx-menu')).toBe(true);
		expect(ctxItems().some((c) => c.textContent === 'Group')).toBe(true);
		clickCtx('Group');
		const m1 = exportedModel();
		expect(m1.nodes[0].group).toBeTruthy();
		expect(m1.nodes[1].group).toBe(m1.nodes[0].group);

		// Plain click on one member selects the WHOLE group (status bar + drag).
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		expect(registry['stSel']!.textContent).toBe('Sel: 2');
		const posBefore = exportedModel().nodes.map((n: any) => [n.x, n.y]);
		// Drag the clicked member — the whole group must follow.
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		fire(registry['canvas'], 'pointermove', { clientX: 540, clientY: 350 });
		fire(registry['canvas'], 'pointerup', { clientX: 540, clientY: 350 });
		const posAfter = exportedModel().nodes.map((n: any) => [n.x, n.y]);
		for (let i = 0; i < 2; i++) {
			expect(posAfter[i][0] - posBefore[i][0]).toBeCloseTo(2, 2); // +90 px = 2 cm
			expect(posAfter[i][1]).toBeCloseTo(posBefore[i][1], 2);
		}

		// Right-click again → Clone / Export… / Ungroup present.
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		const labels = ctxItems().map((c) => c.textContent);
		expect(labels).toContain('Clone');
		expect(labels).toContain('Export…');
		expect(labels).toContain('Ungroup');

		// Export ships only the group's nodes.
		clickCtx('Export…');
		await flush();
		expect(msgs.length).toBe(1);
		expect(msgs[0].model.nodes.map((n: any) => n.id).sort()).toEqual(ids.slice().sort());
		expect(msgs[0].label).toContain('-group');

		// Clone duplicates the group under a fresh id.
		const before = exportedModel().nodes.length;
		clickCtx('Clone');
		const m2 = exportedModel();
		expect(m2.nodes.length).toBe(before * 2);
		const oldGroup = m1.nodes[0].group;
		const copies = m2.nodes.slice(before);
		expect(copies.every((n: any) => n.group && n.group !== oldGroup)).toBe(true);

		// Ungroup releases the original pair.
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350 });
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		clickCtx('Ungroup');
		const m3 = exportedModel();
		expect(m3.nodes.find((n: any) => n.id === ids[0]).group).toBeUndefined();
		expect(m3.nodes.find((n: any) => n.id === ids[1]).group).toBeUndefined();
	});
	it('a press inside the open menu keeps it alive so the item click can run (real-browser path)', async () => {
		(globalThis as any).window.__TIKZ_INIT__ = INIT;
		await bootView();
		await flush();
		dropNode('router', 450, 350);
		dropNode('box', 750, 350);
		const ids = exportedModel().nodes.map((n: any) => n.id);
		fire(nodeEl(ids[0]), 'pointerdown', { clientX: 450, clientY: 350, ctrlKey: true });
		fire(registry['canvas'], 'contextmenu', { clientX: 400, clientY: 300 });
		const menu = registry['ctxMenu'] as El;
		expect(menu.parentNode).toBeTruthy(); // menu is open
		// Real browsers deliver pointerdown (capture phase) BEFORE click. The
		// capture handler on canvasWrap used to remove the menu mid-gesture,
		// killing the item's click — "Group/Clone/Export do nothing" in Joplin
		// while harness tests passed. v0.8.2: presses inside the menu are ignored.
		const groupItem = ctxItems().find((c) => c.textContent === 'Group');
		expect(groupItem).toBeTruthy();
		fire(registry['canvasWrap'], 'pointerdown', { clientX: 400, clientY: 300, target: groupItem });
		expect(menu.parentNode).toBeTruthy(); // still open after the press
		fire(groupItem, 'click', {});
		const m = exportedModel();
		expect(m.nodes[0].group).toBeTruthy();
		expect(m.nodes[1].group).toBe(m.nodes[0].group);
	});
});
