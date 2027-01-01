# Graph layouts for Safe Bash

Make a dependency list or relationship graph readable without positioning every node by hand. This engine turns DOT descriptions into laid-out diagrams for Safe Bash's `dot` and `neato` commands.

Applications can generate a graph description from their data, save it in the virtual workspace, and render a diagram in the same workflow. Parsing, layout, and rendering are composed here for reuse by both commands.

```mermaid
flowchart LR
    A["DOT source"]
    B["Parse and lay out graph"]
    C["Diagram output"]
    A --> B --> C
```

| Layout                   | Command |
| ------------------------ | ------- |
| Directed dependency flow | `dot`   |
| Relationship graph       | `neato` |
| Force-directed graph     | `dot -Kfdp` |
| Multilevel force layout  | `dot -Ksfdp` |
| Circular blocks          | `dot -Kcirco` |
| Nested cluster packing   | `dot -Kosage` |
| Concentric radial rings   | `dot -Ktwopi` |
| Area-weighted treemap     | `dot -Kpatchwork` |

## Use it

With the corresponding command registered:

```sh
printf "digraph { input -> transform -> output }" | dot -Tsvg > flow.svg
```

Applications normally use the [dot](../safe-bash-command-dot/README.md) and [neato](../safe-bash-command-neato/README.md) plugins. Internal consumers can use `renderGraph` and the command options exported by this workspace.

Pass `drawingStyle: { styleSvg(svg) { return svg; } }` in `renderGraph` or command options to style SVG output and the SVG used for PDF/raster conversion. The public `renderSvg` accepts `{ drawingStyle }` as its fourth argument. Omission preserves the original output; styled output still obeys byte limits and owner budgets. Styles receive the complete SVG without changing layout inputs.

Consumers that only need bounded input/output, diagnostics, settings, or plugin registration can import those helpers and their types from `safe-bash-graphviz-engine/common` without loading graph layout and rendering. The root entry re-exports the same helpers and `UsageError` class.

## Behavior and limits

The portable profile supports the `dot`, `neato`, `fdp`, `sfdp`, `circo`, `osage`, `twopi`, `nop`, `nop1`, `nop2`, and `patchwork` layouts, with SVG (`svg`, `svg_inline`), PDF, PNG, JPEG, WebP, JSON (`json`, `json0`, `dot_json`, `xdot_json`), DOT, xdot, canonical DOT, plain/plain-ext, XFig (`fig`), POV-Ray (`pov`), PostScript (`ps`, `ps2`, `eps`), Tcl/Tk (`tk`), PIC (`pic`), and image-map (`cmap`, `cmapx`, `cmapx_np`, `imap`, `imap_np`, `ismap`) output. Unsupported layout names fail before output is written. This is not a promise of full native Graphviz compatibility. `-Tjson` exposes Graphviz-style `objects`, `_gvid` references and xdot drawing operations. `-Tjson0` keeps layout geometry without generating drawing operations; `-Tdot_json` and `-Txdot_json` retain input attributes without adding geometry, with `xdot_json` decoding supplied xdot instructions. `-Txdot` serializes the same drawing operations as length-prefixed UTF-8 strings. `-Txdot1.4` emits the 1.4 dialect, omitting newer font-style operations even when the input requests a later `xdotversion`. `-Txdot1.2` emits version 1.2, omitting newer font-style operations and using the first color of gradient fills. `-Tplain-ext` retains edge port and compass names. `-Tdot` (also `-Tgv`) includes node positions, edge splines, cluster bounds and label geometry. Coordinates come from this engine’s deterministic layout. `GraphvizLimits` controls graph and rendering work. Each input file or stdin may contain consecutive DOT graphs; their rendered outputs are concatenated in order. Input and output byte limits cover the whole command, while graph limits apply to each graph. Vector serialization uses the output allowance remaining after earlier graphs and output jobs; FIG, POV-Ray, PostScript, PIC and image maps count UTF-8 bytes while escaping bounded chunks, before allocating the final encoding. A limit failure publishes no partial output.

Twopi places nodes on concentric rings around a root, using graph distance for ring depth and subtree leaf counts for angular spans. Select it with `dot -Ktwopi` or `layout=twopi`. Graph `root` and node `root=true` choose the center; otherwise the first node farthest from any leaf is used. `ranksep` sets ring gaps in inches (including colon-separated gaps), and `scale` scales the two axes. Disconnected components keep their radial geometry and are packed side by side; their canvas placement and edge routes may differ from native Graphviz. Zero-weight edges do not participate in the radial spanning tree; if this disconnects a component, rendering fails without publishing output.

`patchwork` builds a squarified treemap from node `area` (default 1), with nested cluster membership and graph/cluster `inset`. It replaces node shapes with boxes and ignores input node dimensions. Edges retain their attributes and endpoints but are not routed or drawn. Equal-area tiles keep their input order; upstream Graphviz may reorder ties.

The root graph’s `layout` attribute selects the layout, taking precedence over `-K` and the command name. `-Glayout` supplies a default that explicit graph attributes can override. An empty `layout` falls back to the selected command layout. Neato and circo work is charged together with graph admission before geometry is allocated. Circo arranges biconnected blocks on circles, joins them at articulation nodes, and packs disconnected components separately. `mindist` sets spacing in inches (default `1`); `oneblock=true` puts each connected component on one circle. Graph `root` or node `root=true` selects a starting node. Circle geometry follows the upstream spacing rule; block orientation and disconnected component packing are deterministic and may differ from native Graphviz.

Osage recursively packs clusters and nodes into rectangles, independently of edges. It defaults to array packing with a 4-point gap. `pack` changes the gap; `packmode="arrayN"` selects N columns, with `_c`, `_i`, `_u`, and alignment flags for column order, input order, `sortv` order, and alignment. `packmode="graph"` packs rectangles on a grid. Node positions and cluster bounds follow the upstream packing rules; edges use the shared router.

`renderGraph` applies `maxInputBytes` to UTF-8 DOT strings before parsing and `maxOutputBytes` to the returned bytes in every format. Parsed AST inputs use the graph limits; command input bytes are checked before parsing. An aborted signal rejects with the caller’s reason and is forwarded to PDF and raster conversion.

Commands reserve invocation memory before parsing, layout and rendering, including raster codec working storage and overlapping encoded buffers. Working reservations retire after each render; output remains charged until publication finishes. An owner refusal or cancellation leaves existing output files untouched. Text rendering conservatively admits its configured output capacity (and the separate 16 MiB SVG intermediate for converted formats), so reducing `maxOutputBytes` also reduces that reservation. The optional final `renderGraph` callback admits storage before allocation; callers retain its reservations until they have consumed or transferred the returned bytes and release them on failure too.

See [Graphviz AST](../graphviz-ast/README.md) for structured graph editing.

`-Tsvg_inline` emits an embeddable SVG fragment without an XML declaration, DOCTYPE, or root namespace declaration, using the same geometry as `-Tsvg`.

Without `-T`, commands emit attributed DOT. Repeat `-T` and `-o` to pair formats and files in order; unmatched formats go to stdout. `-O` derives output names from each input and format. `-y` inverts coordinates in DOT, xdot, JSON, and plain output. `-q` suppresses warnings (`-q2` also suppresses error text); `-v` reports the layout and output device on stderr.

Use `-Tformat:renderer:core` to select the portable renderer: `dot` for DOT/xdot/canonical/plain/plain-ext, `json` for all JSON variants, `ps` for PostScript/EPS, `tk` for Tcl/Tk, `pic` for PIC, `fig` for XFig, `pov` for POV-Ray, `map` for image maps, and `svg` for SVG/PDF/raster formats. `-Tformat:` lists the available device. Native Cairo/GD backends are not available.

`size` and `dpi` control rendered dimensions; raster output defaults to 96 DPI.
Pixel limits apply to the final rounded raster dimensions before allocation. Direct command owners
can stop parsing, layout, and rendering with `checkBudget`; refusals propagate
unchanged and leave output destinations intact. Plain output keeps
coordinates in inches and reports the requested size scale separately.

Neato accepts input `pos="x,y"` and edge `len` in inches. `pin=true`, `pin=yes` (both case-insensitive), `pin=1`, or a trailing `!` in `pos` fixes a node during layout; output coordinates are translated together to fit the canvas, preserving pinned relative placement. Set `notranslate=true` to report centered neato coordinates in JSON, DOT, xdot and plain output; `-n` modes instead retain their input origin. SVG and image output keep the whole diagram visible. `maxiter=0` keeps starting positions, and larger iteration budgets are checked against `maxLayoutCost` before layout. Pinned layouts and zero-iteration layouts are not expanded to remove overlaps.

`mode=major` relaxes all nodes together; `mode=KK` relaxes the node with the largest remaining error. `model=shortpath` uses shortest edge-length distances, `model=subset` uses neighborhood differences, and `model=circuit` uses effective electrical resistance. These bounded stress layouts do not promise native Graphviz coordinates. `start=regular` is the deterministic default; numeric seeds, `random` with an optional numeric seed, and `self` (requiring all input positions) are supported. Unsupported modes, models, and starts fail explicitly.

Neato uses the shared edge router after positioning nodes: compass and record ports,
shape outlines, `splines` modes and parallel edges remain visible in the output.
Self-loop labels sit outside the node, and labels contribute to the diagram bounds.

Use `dot -Knop` (or `-Knop1`), or `neato -n` (or `-n1`) to route edges between supplied node positions in points without running the spring solver. `dot -Knop2` or `neato -n2` also retains supplied edge splines and label positions; missing splines are routed normally. The canvas includes the full measured label bounds, even when `lp` places text beyond the nodes. Every node must have a finite `pos`; missing positions fail with a diagnostic instead of inventing a layout. The `nop` selectors also work through the graph `layout` attribute and `renderGraph` layout argument. `-n1` removes overlaps when `overlap=false`; `-n2` keeps relative placement. `-s` interprets ordinary input positions as points; `-sN` sets N input units per inch. The graph attribute `inputscale=N` sets the same scale unless `-s` or `-sN` is supplied; `inputscale=0` means 72 input units per inch. This scales input positions only, leaving edge lengths, node sizes, and output units unchanged. No-layout modes always use points and ignore `-s` and `inputscale`. Attribute flags such as `-Npin` set the value to `true`.

FIG emits XFig 3.2 ellipses, polygons, polylines, sampled X-splines and escaped UTF-8 text, with indexed colors and PostScript font identifiers. It uses Graphviz’s 1440 DPI default for FIG coordinates (the file header declares 1200 units per inch); `dpi` overrides the device scale. Its intermediate SVG scene and parsed geometry are memory-budgeted.

PIC emits troff/PIC page, font, ellipse, polygon and spline commands, including six samples per cubic as in upstream Graphviz. Its legacy device ignores colors and polygon fills; filled ellipses use the PIC default fill. Coordinates use the shared layout and may differ from native Graphviz. Labels are escaped as literal troff text. PostScript uses vector paths and built-in Latin-1 fonts; characters outside Latin-1 become `?`. It does not execute input PostScript or load external resources. Image maps use the same size and DPI as raster output, retain node/edge/cluster links and tooltips, and place graph links last as a fallback. Edge URLs expand `\G`, `\T`, `\H`, `\E` and `\L` to the graph name, tail, head, edge name and edge label, including endpoint and label links. Polygonal nodes such as diamonds, triangles, hexagons, octagons and parallelograms have clickable regions that follow their rendered outlines. Edge links in `cmap`, `cmapx` and `imap` follow the visible straight or curved path with narrow polygons; label links keep their rectangles. Curve subdivision is bounded to 256 segments per cubic. The `_np` variants and `ismap` use rectangular regions.

Select `-Ksfdp` (or `layout=sfdp`) for multilevel spring-electrical placement. It coarsens connected regions, relaxes repulsive and attractive forces, then refines and packs disconnected components. `K` sets the spring scale in inches, `repulsiveforce` sets the electrical exponent, `levels` limits coarsening (`0` disables it), `maxiter` bounds relaxation per level, and integer `start` seeds make layouts reproducible. The default permits node overlaps; `overlap=false` separates node boxes within each component. Coordinates and component packing can differ from native Graphviz. Work, retained memory and cancellation use the same renderer budgets as other layouts.

Select `-Kfdp` or `layout=fdp` for a cooled force-directed layout. It uses its own attractive and repulsive forces, then separates node boxes and packs disconnected components. `K` (default `0.3`) and edge `len` use inches; edge `weight` controls attraction. Numeric `start` seeds are deterministic, `T0` sets the starting temperature, and `maxiter` (default `600`) bounds both force and overlap work before allocation. Input `pos`, `pin`, and `-s` use the same units as ordinary neato input. Pinned nodes keep their relative positions; `maxiter=0` keeps the supplied starting geometry. `overlap=true` skips box separation. Edge routing and canvas padding use the shared renderer, so coordinates and component packing can differ from native Graphviz. Neato’s `-n1` and `-n2` modes retain their separate supplied-position and supplied-spline behavior.

POV-Ray (`-Tpov` or `-Tpov:pov:core`) emits a 3.6 scene with a camera, sky, ground, lighting, swept node/edge outlines, polygon or ellipsoid fills, and escaped text. It uses 72 DPI by default; `dpi`, `resolution` and `size` scale the geometry. Render the scene with POV-Ray and its standard include files. Labels use `timrom.ttf` unless `fontname` supplies a `.ttf` file. As in Graphviz's POV device, dashed strokes become solid sweeps and Bézier controls become B-splines. Layout coordinates come from this engine. SVG intermediates, parsed geometry and final output stay within the command's memory and byte budgets.

Tcl/Tk output (`-Ttk` or `-Ttk:tk:core`) draws into an existing `$c` canvas using polygons, ovals, Bezier lines and text. It follows Graphviz’s 96-DPI default, pen styles, font families and shape/label tags; object IDs are deterministic rather than native pointers. Unfilled nodes have a white fill for canvas hit testing. Labels and font names remain literal Tcl data. Coordinates and text metrics use the shared layout and can differ from native Graphviz.
