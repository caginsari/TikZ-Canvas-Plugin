# TikZ demo (advanced) — multi-AS network with standard Cisco-style symbols

**Requires one setting line** (this diagram uses two standard TikZ libraries):

1. Press **Ctrl+,** → in the left sidebar click **TikZ Renderer**
2. In **Fixed preamble**, paste exactly this line:

   \usetikzlibrary{shapes.symbols,arrows.meta}

3. Click **OK**, then render the block below (compass button or Tools → Render TikZ).

```tikz
\begin{tikzpicture}[
  font=\small,
  router/.style={circle, draw, thick, fill=blue!12, minimum size=11mm, path picture={
    \draw[thick, ->] (-2.0mm, 1.4mm) -- (2.0mm, 1.4mm);
    \draw[thick, ->] ( 2.0mm,-1.4mm) -- (-2.0mm,-1.4mm);
  }},
  switch/.style={rectangle, draw, thick, fill=green!12, minimum size=9.5mm, path picture={
    \draw[thick, <->] (-2.2mm,-2.2mm) -- (2.2mm, 2.2mm);
    \draw[thick, <->] (-2.2mm, 2.2mm) -- (2.2mm,-2.2mm);
  }},
  fw/.style={rectangle, draw, thick, fill=red!10, minimum width=11mm, minimum height=8mm, path picture={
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
  pc/.style={rectangle, draw, thick, fill=blue!8, minimum width=6.5mm, minimum height=4.5mm},
  link/.style={thick},
  ebgp/.style={thick, dashed, -{Stealth}},
  asbox/.style={draw, dashed, rounded corners=8pt, thick, gray},
  aslabel/.style={font=\bfseries, fill=white, inner sep=2pt},
  lbl/.style={font=\scriptsize, fill=white, inner sep=1.5pt}
]

% ---- background ----
\fill[white] (-1.4,-7.2) rectangle (14.3,10.7);

% ---- title ----
\node[font=\large\bfseries] at (6.4,10.0) {Çok Alanlı (Multi-AS) Kurumsal Ağ Mimarisi};

% ---- Internet cloud ----
\node[cloud, draw, thick, cloud puffs=14, aspect=2.2, minimum width=26mm, fill=gray!12, font=\bfseries] (INET) at (6.5,8.5) {Internet};

% ---- AS 65000 (ISP backbone) ----
\node[router, label=left:R1] (R1) at (2.0,5.6) {};
\node[router, label=above:R2] (R2) at (5.0,6.6) {};
\node[router, label=above:R3] (R3) at (8.0,6.6) {};
\node[router, label=right:R4] (R4) at (11.0,5.6) {};
\draw[link] (R1) -- (R2) node[lbl, midway, above left]  {10.0.12.0/30};
\draw[link] (R2) -- (R3) node[lbl, midway, above]       {10.0.23.0/30};
\draw[link] (R3) -- (R4) node[lbl, midway, above right] {10.0.34.0/30};
\draw[link] (R1) -- (R4) node[lbl, midway, below]       {10.0.14.0/30};
\draw[link] (R2) -- (INET);
\draw[link] (R3) -- (INET);
\draw[asbox] (0.6,4.4) rectangle (12.4,7.6);
\node[aslabel, anchor=north west] at (0.6,7.6) {AS 65000 — ISP Omurgası (OSPF Area 0, iBGP)};

% ---- AS 65100 (Enterprise HQ) ----
\node[router, label=right:R5]        (R5)  at (2.2, 2.2) {};
\node[fw,     label=right:FW1]       (FW1) at (2.2, 0.4) {};
\node[switch, label=right:SW1 (core)](SW1) at (2.2,-1.4) {};
\node[switch, label=left:SW2]        (SW2) at (0.2,-3.4) {};
\node[switch, label=right:SW3]       (SW3) at (4.2,-3.4) {};
\node[pc, label=below:PC1] (PC1) at (-0.6,-5.2) {};
\node[pc, label=below:PC2] (PC2) at ( 1.0,-5.2) {};
\node[pc, label=below:PC3] (PC3) at ( 3.4,-5.2) {};
\node[pc, label=below:PC4] (PC4) at ( 5.0,-5.2) {};
\draw[link] (R5) -- (FW1);
\draw[link] (FW1) -- (SW1);
\draw[link] (SW1) -- (SW2) node[lbl, midway, left]  {VLAN 10};
\draw[link] (SW1) -- (SW3) node[lbl, midway, right] {VLAN 20};
\draw[link] (SW2) -- (PC1);
\draw[link] (SW2) -- (PC2);
\draw[link] (SW3) -- (PC3);
\draw[link] (SW3) -- (PC4);
\draw[asbox] (-1.3,-6.4) rectangle (5.7,3.2);
\node[aslabel, anchor=north west] at (-1.3,3.2) {AS 65100 — Kurumsal Merkez};

% ---- AS 65200 (Data center) ----
\node[router, label=left:R6]        (R6)   at (11.0, 2.2) {};
\node[switch, label=left:SW4]       (SW4)  at (11.0, 0.4) {};
\node[server, label=below:SRV1]     (SRV1) at ( 9.6,-1.6) {};
\node[server, label=below:SRV2]     (SRV2) at (12.4,-1.6) {};
\draw[link] (R6) -- (SW4);
\draw[link] (SW4) -- (SRV1);
\draw[link] (SW4) -- (SRV2);
\draw[asbox] (8.7,-2.9) rectangle (13.4,3.2);
\node[aslabel, anchor=north west] at (8.7,3.2) {AS 65200 — Veri Merkezi};

% ---- eBGP sessions ----
\draw[ebgp] (R5) -- (R1) node[lbl, midway, left]  {eBGP 192.0.2.0/30};
\draw[ebgp] (R6) -- (R4) node[lbl, midway, right] {eBGP 198.51.100.0/30};

% ---- legend ----
\draw[rounded corners=6pt, fill=gray!4] (8.4,-7.0) rectangle (14.1,-3.5);
\node[anchor=north west, font=\bfseries] at (8.55,-3.7) {Lejant};
% left column
\draw[thick, fill=blue!12] (9.0,-4.7) circle (2mm);
\draw[thick,->] (8.75,-4.55) -- (9.25,-4.55);
\draw[thick,->] (9.25,-4.85) -- (8.75,-4.85);
\node[anchor=west, font=\scriptsize] at (9.45,-4.7) {Router};
\draw[thick, fill=green!12] (8.8,-5.75) rectangle (9.2,-5.35);
\draw[thick,<->] (8.82,-5.73) -- (9.18,-5.37);
\draw[thick,<->] (8.82,-5.37) -- (9.18,-5.73);
\node[anchor=west, font=\scriptsize] at (9.45,-5.55) {Switch};
\draw[thick, fill=red!10] (8.8,-6.6) rectangle (9.2,-6.2);
\draw (8.8,-6.47) -- (9.2,-6.47); \draw (8.8,-6.33) -- (9.2,-6.33);
\node[anchor=west, font=\scriptsize] at (9.45,-6.4) {Firewall};
% right column
\draw[thick, fill=orange!15] (11.9,-4.8) rectangle (12.5,-4.5);
\draw[thick] (11.95,-4.72) -- (12.45,-4.72); \draw[thick] (11.95,-4.58) -- (12.45,-4.58);
\node[anchor=west, font=\scriptsize] at (12.65,-4.65) {Server};
\draw[thick] (11.9,-5.55) -- (12.5,-5.55);
\node[anchor=west, font=\scriptsize] at (12.65,-5.55) {LAN/WAN};
\draw[thick, dashed, -{Stealth}] (11.9,-6.4) -- (12.5,-6.4);
\node[anchor=west, font=\scriptsize] at (12.65,-6.4) {eBGP};

\end{tikzpicture}
```

Render verified with the plugin's exact toolchain (see `network-advanced.svg` in this folder).
