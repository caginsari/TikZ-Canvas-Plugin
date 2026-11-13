// CM6 content script for the TikZ Renderer plugin.
//
// Runs inside Joplin's main process, attached to the Markdown (CodeMirror 6)
// editor. It exposes two editor commands that the plugin's separate process
// invokes via joplin.commands.execute('editor.execCommand', ...):
//
//   - 'tikz-get-state': returns { doc: string, cursor: number } for the live
//     editor document (markdown source). Offsets are plain character offsets
//     into `doc`, which is all tikzBlocks.ts needs.
//   - 'tikz-apply-edits': applies a batch of {from, to, insert} edits to the
//     document in one transaction (so undo groups them as a single step).
//
// No @codemirror/* imports are needed: everything we use is available on the
// EditorView instance that Joplin hands us as codeMirrorWrapper.editor.

import { MarkdownEditorContentScriptModule, ContentScriptContext } from 'api/types';

export interface TikzEdit {
	from: number;
	to: number;
	insert: string;
}

export default (_context: ContentScriptContext): MarkdownEditorContentScriptModule => {
	return {
		plugin: (codeMirrorWrapper) => {
			const editor = codeMirrorWrapper.editor as any; // CM6 EditorView

			codeMirrorWrapper.registerCommand('tikz-get-state', () => {
				if (!editor || typeof editor.state !== 'object') {
					throw new Error('TikZ Renderer: no CodeMirror 6 editor available (use the Markdown editor)');
				}
				return {
					doc: editor.state.doc.toString(),
					cursor: editor.state.selection.main.head,
				};
			});

			codeMirrorWrapper.registerCommand('tikz-apply-edits', (edits: TikzEdit[]) => {
				if (!Array.isArray(edits) || edits.length === 0) {
					return { ok: false, reason: 'no edits' };
				}
				const docLength = editor.state.doc.length;
				for (const e of edits) {
					if (typeof e.from !== 'number' || typeof e.to !== 'number' || typeof e.insert !== 'string') {
						return { ok: false, reason: 'malformed edit' };
					}
					if (e.from < 0 || e.to > docLength || e.from > e.to) {
						return { ok: false, reason: 'edit out of range' };
					}
				}
				editor.dispatch({
					changes: edits.map((e: TikzEdit) => ({ from: e.from, to: e.to, insert: e.insert })),
				});
				return { ok: true, applied: edits.length };
			});
		},
	};
};
