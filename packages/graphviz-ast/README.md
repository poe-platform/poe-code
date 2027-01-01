# Graphviz AST

Show a dependency graph or workflow from DOT source without provisioning a graph-rendering executable. Graphviz AST parses the supported syntax, calculates a layered layout or an area-weighted treemap, and produces SVG inside your application.

Use it for previews that also need editable graph data. The AST lets you inspect or change nodes and edges before rendering, while deterministic layout makes repeated input produce a stable diagram.

```mermaid
flowchart LR
    Need["DOT describing dependencies or a workflow"] --> Work["Inspect the graph and compute its layout"]
    Work --> Result["Display an SVG preview or save edited DOT"]
```

## What you can do

| API                                | Use                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `parseDot(source)`                 | Read directed/undirected DOT, clusters, defaults, chains, ports and HTML label IDs |
| `parseDotGraphs(source)`          | Iterate consecutive DOT graphs from a file or input stream                         |
| `serializeDot(graph)`              | Write an editable DOT AST back to DOT                                              |
| `layoutGraph(graph, options?)`     | Resolve graph semantics and calculate nodes, clusters, edge paths and bounds       |
| `labelSize(attributes)`          | Measure resolved plain or HTML labels for custom placement                         |
| `renderSvg(layout, maxOutputBytes?, checkBudget?, options?)` | Render graph geometry and labels as SVG                                     |
| `optimizeSvg(svg, { precision? })` | Apply SVGO 4 default optimizations to styles, IDs, colors, shapes and paths    |

## Get started

```ts
import { parseDot, layoutGraph, renderSvg, optimizeSvg } from "@poe-code/graphviz-ast";

const graph = parseDot(`digraph workflow {
  rankdir=LR;
  node [shape=box, style=rounded];
  subgraph cluster_build { label="Build"; compile -> test; }
  test -> publish;
}`);
const geometry = layoutGraph(graph);
const svg = optimizeSvg(renderSvg(geometry), { precision: 2 });
```

## Usage notes

Pass `{ drawingStyle }` as the fourth `renderSvg` argument to transform the complete SVG with a reusable `{ readonly styleSvg: (svg: string) => string }` object. Omitting it preserves the original output. Layout inputs remain unchanged, and styled output obeys the same UTF-8 byte limit and budget callback.

Set node `peripheries=0` to hide the outline while keeping its fill and label, or `peripheries=2` / `3` for additional outlines. Explicit values override multi-outline shape defaults such as `doublecircle`; up to 256 outlines are supported.

Use `style=striped` on box, rect, rectangle or square nodes with `fillcolor="red:blue"` for vertical color bands. Optional fractions such as `fillcolor="red;.25:blue"` control their widths; unspecified fractions share the remaining space. The node outline keeps its color, width and dash style.

Set `layout=patchwork` on the graph (or `options.graph.layout`) for a squarified treemap. Node `area` defaults to 1 and determines rectangle area; clusters group rectangles, and graph/cluster `inset` adds space around their children. Nodes become boxes regardless of their input shape or size. Edges remain in the graph data but are not routed or drawn.

Parse DOT graphs, calculate layered layouts, and render deterministic SVG without
a Graphviz executable, DOM, or network access. SVG optimization bundles the SVGO 4
browser runtime, retains the 256-level XML nesting limit, and does not expand DTD entities. This private
package supplies the graph engine for safe-bash Graphviz commands. Nodes default
to unfilled ellipses with black outlines and 14-point Times text. Set DOT
attributes or `layoutGraph` options to customize their appearance. Node
`style=wedged, fillcolor="red:blue"` fills ellipses and circles with counterclockwise
color wedges; optional fractions such as `red;0.25:blue` control their angles.
`style=diagonals` adds corner cuts on polygons and horizontal chords on ellipses;
combine it with `filled` to paint the interior. Graph background
`bgcolor` names use Graphviz’s default X11 colors (for example, `green` is
`#00ff00`). Brewer backgrounds use one-based indices with `colorscheme=accent3;
bgcolor="1"`, or an explicit override such as `bgcolor="/greens9/9"`. Literal RGB
values and transparent backgrounds are preserved. This product includes color
specifications and designs developed by Cynthia Brewer (http://colorbrewer.org/). Reopening a named
subgraph retains its defaults, attributes and combined node membership; anonymous
subgraphs keep independent scopes. Comma-separated node lists retain ports and
shared attributes: `a,b -> c,d` creates all four edges. Semicolons separate
statements. Pass
`positions` in resolved node order to route edges around supplied point coordinates;
compass and record ports, shape clipping, spline modes, parallel edges and labels
use the same routing as the layered layout. Set `headclip=false` or `tailclip=false`
to extend that end to the node or record-port center; explicit compass ports keep
their selected attachment point. Edge `headlabel` and `taillabel` sit
at the routed endpoints; `labeldistance` and `labelangle` control their placement,
and `labelfontname`, `labelfontsize`, and `labelfontcolor` override the edge font.
Endpoint labels expand the canvas to keep their text visible. Node and edge `xlabel` attributes add
external labels after routing without replacing normal labels or changing node
spacing. Their bounds extend the canvas; crowded labels may overlap. Set
`decorate=true` on a labeled edge to underline its label and connect it to the
edge. SVG output is checked before appending each fragment, with a default
16 MiB byte limit. Pass `checkBudget` in the options to `parseDot`,
`parseDotGraphs`, and `layoutGraph`, or as the third argument to `renderSvg` and
`serializeDot`, to stop work when an owning budget refuses it. The callback runs
during parsing, layout, and rendering and its thrown reason is preserved.

Compound edges (`compound=true` with `lhead`/`ltail`) stop at the named cluster
frames. Numeric `ratio`, `ratio=fill`, and `ratio=expand` adjust layout spacing;
node dimensions stay unchanged. `size` bounds rendered output in inches (`!`
also allows enlargement), and `dpi` scales SVG output without changing layout
coordinates. Layout and rendering reject arithmetic that produces nonfinite
geometry; large finite SVG numbers retain their value without rounding overflow.

SVG previews preserve DOT arrow primitives (including open, half and compound arrows),
polygon shapes such as hexagons, HTML table cells and text styles, and graph, cluster,
node and edge hyperlinks. HTML labels are measured with their cells and padding so
layout reserves space for the rendered label. Labels never load external resources;
unsupported shapes and HTML tags return an error instead of silently substituting
content. HTML nesting, table spans and polygon sides are bounded.

Plain labels expand `\G` to the graph name, `\N` to the node name, and edge
`\T`, `\H`, and `\E` to the tail, head, and edge name. Use `\\` for a literal
backslash; `\n`, `\l`, and `\r` keep their line alignment. Expanded labels count
against `layoutGraph`'s `maxOutputBytes` and `maxLayoutCost` budgets before layout.

Quoted angle brackets stay literal: `label="<B>Hello</B>"` displays the tags,
while `label=<<B>Hello</B>>` displays bold text. Parsing retains HTML token
metadata through object spreads and unrelated AST edits. New string values are
literal; to author HTML in an AST, import `htmlIds` and set
`attributes[htmlIds] = { label: attributes.label }`. Serialization accepts a
UTF-8 byte limit as its second argument (16 MiB by default) and checks it before
growing the output.
