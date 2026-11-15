// Pure functions for the TikZ Canvas feature: the visual editor's model,
// (de)serialization, and TikZ code generation. No Joplin/Node imports.
//
// Round-trip convention (proven by TikZiT): the visual model is stored as a
// LaTeX comment line inside the TikZ block, so it survives compilation,
// syncing, and manual code edits around it:
//
//   %% tikz-canvas:v1:{"nodes":[...],"edges":[...]}

export type CanvasNodeType = 'router' | 'switch' | 'firewall' | 'server' | 'host' | 'cloud' | 'box';

export interface CanvasNode {
	id: string;
	type: CanvasNodeType;
	/** Position in TikZ centimetres (y up). */
	x: number;
	y: number;
	label: string;
}

export interface CanvasEdge {
	from: string;
	to: string;
	label?: string;
	dashed?: boolean;
}

export interface CanvasModel {
	nodes: CanvasNode[];
	edges: CanvasEdge[];
}

export const CANVAS_MODEL_PREFIX = '%% tikz-canvas:v1:';

/**
 * Extracts the canvas model embedded in a TikZ block's content, or null if
 * there is none (hand-written block) or it is malformed.
 */
export function parseCanvasModel(content: string): CanvasModel | null {
	for (const line of content.split('\n')) {
		const trimmed = line.trim();
		if (!trimmed.startsWith(CANVAS_MODEL_PREFIX)) continue;
		try {
			const parsed = JSON.parse(trimmed.slice(CANVAS_MODEL_PREFIX.length));
			if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) return null;
			return parsed as CanvasModel;
		} catch {
			return null;
		}
	}
	return null;
}

/**
 * Minimal LaTeX escaping for user-provided labels (Turkish and other Unicode
 * passes through untouched — XeTeX handles it). Single pass so replacements
 * never re-escape their own output.
 */
export function escapeLatex(s: string): string {
	return s.replace(/[\\%&#_${}~^]/g, (ch) => {
		switch (ch) {
			case '\\': return '\\textbackslash{}';
			case '{': return '\\{';
			case '}': return '\\}';
			case '~': return '\\textasciitilde{}';
			case '^': return '\\textasciicircum{}';
			default: return '\\' + ch; // % & # _ $
		}
	});
}

function round2(n: number): string {
	return (Math.round(n * 100) / 100).toString();
}

/** The style header shared by all canvas-generated diagrams (core TikZ only). */
const STYLE_HEADER = String.raw`\begin{tikzpicture}[
  font=\small,
  router/.style={circle, draw, thick, fill=blue!12, minimum size=11mm, path picture={
    \draw[thick, ->] (-2.0mm, 1.4mm) -- (2.0mm, 1.4mm);
    \draw[thick, ->] ( 2.0mm,-1.4mm) -- (-2.0mm,-1.4mm);
  }},
  switch/.style={rectangle, draw, thick, fill=green!12, minimum size=9.5mm, path picture={
    \draw[thick, <->] (-2.2mm,-2.2mm) -- (2.2mm, 2.2mm);
    \draw[thick, <->] (-2.2mm, 2.2mm) -- (2.2mm,-2.2mm);
  }},
  firewall/.style={rectangle, draw, thick, fill=red!10, minimum width=11mm, minimum height=8mm, path picture={
    \draw (-3mm, 1.3mm) -- (3mm, 1.3mm);
    \draw (-3mm, 0.0mm) -- (3mm, 0.0mm);
    \draw (-3mm,-1.3mm) -- (3mm,-1.3mm);
    \draw (-1.5mm, 2.6mm) -- (-1.5mm, 1.3mm);
    \draw ( 1.5mm, 2.6mm) -- ( 1.5mm, 1.3mm);
    \draw ( 0.0mm, 1.3mm) -- ( 0.0mm, 0.0mm);
    \draw (-1.5mm, 0.0mm) -- (-1.5mm,-1.3mm);
    \draw ( 1.5mm, 0.0mm) -- ( 1.5mm,-1.3mm);
  }},
  server/.style={rectangle, draw, thick, fill=orange!15, minimum width=10mm, minimum height=7mm, path picture={
    \draw[thick] (-3mm, 0.9mm) -- (3mm, 0.9mm);
    \draw[thick] (-3mm,-0.9mm) -- (3mm,-0.9mm);
    \fill[black] (-2.3mm, 1.9mm) circle (0.25mm);
    \fill[black] (-2.3mm,-1.9mm) circle (0.25mm);
  }},
  host/.style={rectangle, draw, thick, fill=blue!8, minimum width=7mm, minimum height=5mm},
  cloud/.style={ellipse, draw, thick, dashed, fill=gray!12, minimum width=22mm, minimum height=12mm},
  box/.style={rectangle, draw, thick, fill=violet!8, minimum width=12mm, minimum height=8mm},
  link/.style={thick}
]`;

/**
 * Generates complete TikZ block content (styles + background + nodes + edges
 * + embedded model comment) from a canvas model.
 */
export function generateTikz(model: CanvasModel): string {
	const lines: string[] = [STYLE_HEADER];

	// White background covering the diagram (or a default area when empty).
	let minX = 0, minY = 0, maxX = 10, maxY = 6;
	if (model.nodes.length > 0) {
		minX = Math.min(...model.nodes.map((n) => n.x)) - 1.2;
		maxX = Math.max(...model.nodes.map((n) => n.x)) + 1.2;
		minY = Math.min(...model.nodes.map((n) => n.y)) - 1.2;
		maxY = Math.max(...model.nodes.map((n) => n.y)) + 1.2;
	}
	lines.push(`  \\fill[white] (${round2(minX)},${round2(minY)}) rectangle (${round2(maxX)},${round2(maxY)});`);

	for (const node of model.nodes) {
		const label = escapeLatex(node.label);
		lines.push(`  \\node[${node.type}] (${node.id}) at (${round2(node.x)},${round2(node.y)}) {${label}};`);
	}

	for (const edge of model.edges) {
		const style = edge.dashed ? 'link, dashed' : 'link';
		const labelPart = edge.label
			? ` node[midway, above, font=\\scriptsize] {${escapeLatex(edge.label)}}`
			: '';
		lines.push(`  \\draw[${style}] (${edge.from}) -- (${edge.to})${labelPart};`);
	}

	lines.push(`  ${CANVAS_MODEL_PREFIX}${JSON.stringify(model)}`);
	lines.push('\\end{tikzpicture}');
	return lines.join('\n');
}

/** Styles the canvas view needs for its node-type palette (label + color). */
export const CANVAS_NODE_TYPES: Array<{ type: CanvasNodeType; label: string }> = [
	{ type: 'router', label: 'Router' },
	{ type: 'switch', label: 'Switch' },
	{ type: 'firewall', label: 'Firewall' },
	{ type: 'server', label: 'Server' },
	{ type: 'host', label: 'Host' },
	{ type: 'cloud', label: 'Cloud' },
	{ type: 'box', label: 'Box' },
];
