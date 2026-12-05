// Pure undo/redo history for the TikZ Canvas model (phase 7).
//
// No DOM, no Joplin imports: usable from canvasView.js (bundled in by
// webpack via require('./canvasHistory')) and unit-testable under Node.
//
// Stack semantics ("snapshot before change"):
//   - A new operation records a deep copy of the state it is about to
//     replace: push(snap) grows the undo stack and CLEARS the redo stack
//     (a fresh edit invalidates all future states, standard editor rule).
//   - Undo pops one past state and stashes the live state on the redo stack.
//   - Redo pops from the redo stack and re-records the live state on the
//     undo stack WITHOUT clearing it (pushNoClear) — that would destroy the
//     past.
// Snapshots are plain JSON data ({nodes, edges, selected, ...}); the caller
// is responsible for deep-copying before handing a snapshot over.

function createHistory(limit) {
	var undoStack = [];
	var redoStack = [];
	function cap(stack) { while (stack.length > limit) stack.shift(); }
	return {
		limit: limit,
		/** New operation: record pre-state, invalidate any pending redo. */
		push: function (snap) { undoStack.push(snap); cap(undoStack); redoStack.length = 0; },
		/** Redo path: restore the live state onto the past without clearing it. */
		pushNoClear: function (snap) { undoStack.push(snap); cap(undoStack); },
		/** Undo path: park the live state so redo can bring it back. */
		stashRedo: function (snap) { redoStack.push(snap); cap(redoStack); },
		popUndo: function () { return undoStack.length ? undoStack.pop() : null; },
		popRedo: function () { return redoStack.length ? redoStack.pop() : null; },
		canUndo: function () { return undoStack.length > 0; },
		canRedo: function () { return redoStack.length > 0; },
		clear: function () { undoStack.length = 0; redoStack.length = 0; },
	};
}

if (typeof module !== 'undefined' && module.exports) {
	module.exports = { createHistory: createHistory };
}
