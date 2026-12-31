# Diagram Renderer

Put the same diagram in a web preview, Word document, and PDF without redrawing it for each output. Diagram Renderer turns supported Mermaid or DOT source into a vector scene and SVG that the document writers can reuse.

Use it in a report generator where diagram source is easier to maintain than exported images. Layout happens in Rust without starting a browser or a separate graph-rendering process; supported syntax and rendering limits are listed below.

```mermaid
flowchart LR
    Need["Diagram source in a report"] --> Work["Lay out one reusable vector scene"]
    Work --> Result["Preview it or include it in Word and PDF"]
```

## Get started

```rust
let diagram = diagram_renderer_rust::render_mermaid(
    "flowchart LR\n    Plan --> Build\n    Build --> Review",
    1_000_000,
)?;
# Ok::<(), String>(())
```

The result contains the shared vector scene and SVG derived from that scene.
Use `render_mermaid_svg(source, limit)` for native `mmdc` SVG with semantic
`mmdc-node`, `mmdc-edge`, label groups and accessibility metadata, without a shell.

## Usage notes

Mermaid supports the native engine's flowchart, sequence, state, class, ER, pie, Gantt, git graph, mindmap, timeline, journey, C4 and Sankey families. C4 supports context, container, component, dynamic and deployment views with people, systems, containers, components, database/queue variants, nested boundaries and labeled relationships. Native layout preserves their visible content using the shared theme; the recorded comparison targets Mermaid 13.0.0, not identical upstream geometry. C4 styling/layout macros, links and relationships to boundaries are not supported. Quadrant charts support titles, axis and quadrant labels, and labeled points with coordinates from 0 to 1; point classes and custom point styles are not supported. Recorded quadrant references target Mermaid 13.0.0 acceptance and normalized point placement, not exact upstream geometry. XY charts (`xychart` and `xychart-beta`) support bar and line series, categorical or numeric axes, titles and horizontal layouts. Their recorded reference targets Mermaid 13.0.0; native spacing and tick placement are independent of upstream geometry. Kanban boards retain indented column/card membership, quoted labels, tickets, assignees and priority colors. Recorded Kanban examples target Mermaid 13.0.0 acceptance, labels, containment and ordering, not identical geometry; icon/class annotations and other metadata keys are not supported. Radar charts (`radar` and `radar-beta`) show clockwise labeled axes, closed curves, positional or named-axis values, scale bounds, legends and circular or polygon grids. Recorded acceptance and rendering references target Mermaid 13.0.0; curves use local straight segments rather than upstream smoothing. Treemaps (`treemap` and `treemap-beta`) render quoted sections and leaves, nested by indentation, with nonnegative decimal values after `:` or `,`. Rectangle areas follow sibling values; section totals and labels remain visible, and zero values take no area. The recorded reference targets Mermaid 13.0.0 acceptance and visible content; local slice-and-dice geometry is independent. Treemap class styling is not supported. DOT uses the native `dot` layout, including clusters, record fields, node shapes, edge labels and endpoint labels. The `render_dot_svg` API and native `dot -Tsvg` output preserve node `URL`/`href` links, targets and tooltips with XML escaping, without resolving link destinations. Native `dot` and `neato` JSON output uses Graphviz objects with `_gvid` IDs, integer edge references, string positions and sizes, and xdot drawing operations. Its schema is checked against recorded Graphviz 16.1.3 output; layout coordinates remain native. Requirement diagrams render the six requirement types and elements with their fields, all seven relationship kinds, forward or reverse arrows, and TB/BT/LR/RL directions. Their recorded acceptance and visible-content reference targets Mermaid 13.0.0; native layout geometry is independent. Block diagrams (`block` and `block-beta`) render columns, automatic columns, spans, spaces, nested composites, flowchart node shapes, labeled connections, and node styles. The recorded block reference targets Mermaid 13.0.0 acceptance and visible content, with independent native geometry; composite endpoints and directional block-arrow shapes are not supported. Packet diagrams (`packet` and `packet-beta`) retain contiguous bit ranges, single-bit and relative-size fields, labels and bit numbers across 32-bit rows. Recorded acceptance and rendering references target Mermaid 13.0.0; geometry is local, and more than 10,000 rows fails instead of truncating. Architecture (`architecture` and `architecture-beta`) retains services, nested groups, junctions, named sides, arrows, edge labels, and `{group}` boundary connections, checked against Mermaid 13.0.0. Built-in icons use schematic shapes and captions; text icons retain their text. External icon packs and alignment directives are unsupported, and geometry is local. Info diagrams (`info`, optionally followed by `showInfo`) display `v13.0.0`, the targeted Mermaid compatibility version. Accessibility titles and descriptions are retained; display titles are hidden, matching recorded Mermaid 13.0.0 behavior. Unknown Mermaid families and diagram hyperlinks return explicit errors. Soft shadows use translucent vector layers. This package retains the native engines' supported syntax; it is not a full replacement for every upstream Mermaid or Graphviz feature.

DOT box, rect, rectangle and square nodes support `style=striped` with color lists such as `fillcolor="red:blue"`. Fractions such as `red;.25:blue` control band widths; unspecified fractions share the remaining space. Ellipses and circles support `style=wedged` with the same color lists and fractions, starting at the right and proceeding counterclockwise. SVG and editable vector scenes retain outlines and labels.

Typography and palettes live in the Rust `theme` module, shared by Mermaid and
Graphviz. Both default to the existing Mermaid sans-serif appearance, muted
borders and connectors, and rounded boxes. Explicit DOT shapes, fonts, colors,
and nested defaults retain precedence. `render_mermaid_with_config` and
`render_graphviz_with_config` accept `theme::Config`, parsed from Safe Bash's
existing configuration JSON. Host tokens are defaults; authored configuration
wins. Typography is expressed in CSS pixels and converted to points for DOT.
The theme changes the scene before serialization, so SVG and document consumers
receive identical style choices. Font families still need to be available to the
consumer; a PDF writer may reject unsupported fonts.

Sankey diagrams accept `sankey` and `sankey-beta` with `source,target,value` CSV rows, including quoted labels and doubled quotes. Flow widths reflect finite nonnegative values; node labels show the larger of their incoming and outgoing totals. Cycles, invalid numbers and resource limits return explicit errors. The native layout is checked against recorded Mermaid 13.0.0 acceptance and visible content, not upstream pixel geometry or every Mermaid version.
