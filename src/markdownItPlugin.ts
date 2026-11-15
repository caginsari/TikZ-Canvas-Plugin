// Markdown-it content script for the TikZ Renderer plugin.
//
// Runs inside Joplin's renderer process and customises how notes are rendered
// to HTML: ```tikz code fences are wrapped in a collapsed <details> element,
// so the rendered image (inserted by the plugin right after the fence) is
// what the reader sees, while the source stays one click away. The editor is
// untouched — the code remains fully visible there.

import { ContentScriptContext, MarkdownItContentScriptModule } from 'api/types';

export default (_context: ContentScriptContext): MarkdownItContentScriptModule => {
	return {
		plugin: (markdownIt: any) => {
			const defaultFence = markdownIt.renderer.rules.fence;

			markdownIt.renderer.rules.fence = function (
				tokens: any[],
				idx: number,
				options: any,
				env: any,
				self: any,
			): string {
				const token = tokens[idx];
				const lang = String(token.info ?? '').trim().split(/\s+/)[0].toLowerCase();
				if (lang === 'tikz') {
					const escaped = markdownIt.utils.escapeHtml(token.content);
					return (
						'<details class="tikz-source"><summary>TikZ source</summary>' +
						`<pre><code>${escaped}</code></pre></details>\n`
					);
				}
				if (defaultFence) return defaultFence(tokens, idx, options, env, self);
				return self.renderToken(tokens, idx, options);
			};
		},

		assets: () => [
			{
				inline: true,
				mime: 'text/css',
				text: `
					details.tikz-source {
						margin: 0.4em 0 0.8em 0;
						font-size: 0.85em;
					}
					details.tikz-source > summary {
						cursor: pointer;
						opacity: 0.55;
						user-select: none;
						list-style: none;
					}
					details.tikz-source > summary::before {
						content: '▸ ';
					}
					details.tikz-source[open] > summary::before {
						content: '▾ ';
					}
					details.tikz-source > summary:hover {
						opacity: 0.9;
					}
					details.tikz-source > pre {
						margin-top: 0.3em;
					}
				`,
			},
		],
	};
};
