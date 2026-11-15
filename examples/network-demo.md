# TikZ demo — computer network with 3 autonomous systems

Paste the block below into a Joplin note and click **Render TikZ**.
It uses **only core TikZ** — no plugin settings changes are needed.
The white background rectangle keeps it readable on dark Joplin themes.

```tikz
\begin{tikzpicture}[
    router/.style={draw, circle, thick, fill=red!15, minimum size=9mm, font=\small\bfseries},
    switch/.style={draw, rectangle, thick, fill=green!15, minimum width=13mm, minimum height=7mm, font=\small\bfseries},
    host/.style={draw, rectangle, fill=blue!10, minimum width=8mm, minimum height=5mm, font=\scriptsize},
    server/.style={draw, rectangle, thick, fill=orange!15, minimum width=11mm, minimum height=6mm, font=\scriptsize\bfseries},
    link/.style={thick},
    bgp/.style={thick, dashed},
    asbox/.style={draw, dashed, rounded corners=8pt, thick, gray},
    aslabel/.style={font=\bfseries, fill=white, inner sep=2pt}
  ]
  % --- white background (opaque SVG, readable on dark Joplin themes) ---
  \fill[white] (-1.7,-6.3) rectangle (13.5,5.2);

  % ===== AS 100 - ISP backbone =====
  \node[router] (R1) at (1.5,3) {R1};
  \node[router] (R2) at (4.5,4) {R2};
  \node[router] (R3) at (7.5,3) {R3};
  \draw[link] (R1) -- (R2) node[midway, above left, font=\scriptsize] {10.0.12.0/30};
  \draw[link] (R2) -- (R3) node[midway, above right, font=\scriptsize] {10.0.23.0/30};
  \draw[link] (R1) -- (R3) node[midway, below, font=\scriptsize] {iBGP};
  \draw[asbox] (-0.2,1.6) rectangle (9.2,5.0);
  \node[aslabel, anchor=north west] at (-0.2,5.0) {AS 100 — ISP Omurgası};

  % ===== AS 200 - enterprise =====
  \node[router] (R4) at (1.5,-1) {R4};
  \node[switch] (SW1) at (-0.3,-3) {SW1};
  \node[switch] (SW2) at (3.3,-3) {SW2};
  \node[host] (PC1) at (-1.0,-5) {PC1};
  \node[host] (PC2) at (0.6,-5) {PC2};
  \node[host] (PC3) at (3.9,-5) {PC3};
  \draw[link] (R4) -- (SW1);
  \draw[link] (R4) -- (SW2);
  \draw[link] (SW1) -- (PC1);
  \draw[link] (SW1) -- (PC2);
  \draw[link] (SW2) -- (PC3);
  \draw[asbox] (-1.5,-5.8) rectangle (4.9,-0.2);
  \node[aslabel, anchor=north west] at (-1.5,-0.2) {AS 200 — Kurumsal Ağ};

  % ===== AS 300 - data center =====
  \node[router] (R5) at (11,3) {R5};
  \node[switch] (SW3) at (11,-0.5) {SW3};
  \node[server] (SRV1) at (10,-3) {SRV1};
  \node[server] (SRV2) at (12,-3) {SRV2};
  \draw[link] (R5) -- (SW3);
  \draw[link] (SW3) -- (SRV1);
  \draw[link] (SW3) -- (SRV2);
  \draw[asbox] (9.8,-3.8) rectangle (13.2,4.2);
  \node[aslabel, anchor=north west] at (9.8,4.2) {AS 300 — Veri Merkezi};

  % ===== inter-AS links (eBGP) =====
  \draw[bgp] (R4) -- (R1) node[midway, left, font=\scriptsize] {eBGP};
  \draw[bgp] (R5) -- (R3) node[midway, above, font=\scriptsize] {eBGP};
\end{tikzpicture}
```

## Features this demonstrates

- **Opaque white background** (`\fill[white] … rectangle …` drawn first) — essential on dark themes.
- **Custom node styles** (`router`, `switch`, `host`, `server`) with light `color!15` fills (color *mixing* works fine; color *gradients/shadings* do not).
- **Dashed rounded rectangles** as AS boundaries, labels with Unicode (`Omurgası`, `Kurumsal Ağ`, `Veri Merkezi`).
- **Edge labels** (`midway`), link types (`thick`, `dashed`), `/30` subnet annotations, iBGP/eBGP sessions.
- Edit anything (move a node, add a PC) and re-render: the image updates in place, code stays untouched.
