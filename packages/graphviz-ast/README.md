# Graphviz AST

Parse DOT graphs, calculate layered layouts, and render deterministic SVG. Build graph previews without a Graphviz executable, DOM, or network service.

```mermaid
flowchart LR
    Input["DOT graph"] --> Work["Graph AST and layout"]
    Work --> Output["SVG diagram"]
```

## What you can do

| API                                | Use                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `parseDot(source)`                 | Read directed/undirected DOT, clusters, defaults, chains, ports and HTML label IDs |
| `serializeDot(graph)`              | Write an editable DOT AST back to DOT                                              |
| `layoutGraph(graph, options?)`     | Resolve graph semantics and calculate nodes, clusters, edge paths and bounds       |
| `renderSvg(layout)`                | Render graph geometry and labels as SVG                                            |
| `optimizeSvg(svg, { precision? })` | Strip comments/metadata, round geometry, compact paths and flatten empty groups    |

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

Parse DOT graphs, calculate layered layouts, and render deterministic SVG without
a Graphviz executable, DOM, network access, or runtime dependencies. This private
package supplies the graph engine for safe-bash Graphviz commands.
