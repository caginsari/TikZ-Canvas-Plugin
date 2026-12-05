import { describe, it, expect } from 'vitest';
// Plain-JS module (bundled into canvasView.js by webpack); no types needed.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createHistory } = require('../src/canvasHistory');

describe('canvasHistory', () => {
	it('starts empty', () => {
		const h = createHistory(10);
		expect(h.canUndo()).toBe(false);
		expect(h.canRedo()).toBe(false);
		expect(h.popUndo()).toBeNull();
		expect(h.popRedo()).toBeNull();
	});

	it('push/popUndo are LIFO and a new push clears redo', () => {
		const h = createHistory(10);
		h.push({ v: 'a' });
		h.push({ v: 'b' });
		expect(h.canRedo()).toBe(false);
		expect(h.popUndo()).toEqual({ v: 'b' });
		expect(h.popUndo()).toEqual({ v: 'a' });
	});

	it('mirrors the editor undo/redo flow (push before change)', () => {
		const h = createHistory(10);
		const S0 = { nodes: [] };
		h.push(S0); // op1 records the pre-state; live state becomes S1
		const S1 = { nodes: ['n0'] };
		// undo: popUndo + stashRedo(current)
		expect(h.canUndo()).toBe(true);
		const prev = h.popUndo();
		h.stashRedo(S1);
		expect(prev).toBe(S0);
		// redo: popRedo + pushNoClear(current)
		expect(h.canRedo()).toBe(true);
		const next = h.popRedo();
		h.pushNoClear(S0);
		expect(next).toBe(S1);
		// the past survived the redo (pushNoClear must not clear it)
		expect(h.canUndo()).toBe(true);
		expect(h.popUndo()).toBe(S0);
	});

	it('a fresh operation invalidates pending redo', () => {
		const h = createHistory(10);
		h.push({ v: 'a' });
		h.stashRedo({ v: 'after-a' }); // simulates one undo
		expect(h.canRedo()).toBe(true);
		h.push({ v: 'b' }); // new op
		expect(h.canRedo()).toBe(false);
	});

	it('caps the undo stack at the limit (oldest drops first)', () => {
		const h = createHistory(3);
		for (let i = 0; i < 5; i++) h.push({ i });
		expect(h.popUndo()).toEqual({ i: 4 });
		expect(h.popUndo()).toEqual({ i: 3 });
		expect(h.popUndo()).toEqual({ i: 2 });
		expect(h.canUndo()).toBe(false);
	});

	it('stashRedo caps at the limit (defensive — a real undo/redo flow can never exceed it, since each stash pairs with one popUndo)', () => {
		const h = createHistory(2);
		h.stashRedo({ live: 'a' });
		h.stashRedo({ live: 'b' });
		h.stashRedo({ live: 'c' }); // oldest ('a') must be dropped
		expect(h.popRedo()).toEqual({ live: 'c' });
		expect(h.popRedo()).toEqual({ live: 'b' });
		expect(h.canRedo()).toBe(false);
	});

	it('clear() empties both stacks', () => {
		const h = createHistory(10);
		h.push({ v: 'a' });
		h.stashRedo({ v: 'r' });
		h.clear();
		expect(h.canUndo()).toBe(false);
		expect(h.canRedo()).toBe(false);
	});
});
