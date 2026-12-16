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

## Use it

With the corresponding command registered:

```sh
printf "digraph { input -> transform -> output }" | dot -Tsvg > flow.svg
```

Applications normally use the [dot](../safe-bash-command-dot/README.md) and [neato](../safe-bash-command-neato/README.md) plugins. Internal consumers can use `renderGraph` and the command options exported by this workspace.

## Behavior and limits

The supported layout and output profile is defined by the command implementation; this is not a promise of full native Graphviz compatibility. `-Tjson` exposes Graphviz-style `objects`, `_gvid` references and xdot drawing operations. `-Tdot` includes node positions, edge splines, cluster bounds and label geometry. Coordinates come from this engine’s deterministic layout. `GraphvizLimits` controls graph and rendering work. Each input file or stdin may contain consecutive DOT graphs; their rendered outputs are concatenated in order. Input and output byte limits cover the whole command, while graph limits apply to each graph.

See [Graphviz AST](../graphviz-ast/README.md) for structured graph editing.

Without `-T`, commands emit attributed DOT. Repeat `-T` and `-o` to pair formats and files in order; unmatched formats go to stdout. `-O` derives output names from each input and format. `-y` inverts coordinates in DOT, JSON, and plain output. `-q` suppresses warnings (`-q2` also suppresses error text); `-v` reports the layout and output device on stderr.

Use `-Tformat:renderer:core` to select the portable renderer: `dot` for DOT/canonical/plain, `json` for JSON, and `svg` for SVG/PDF/raster formats. `-Tformat:` lists the available device. Native Cairo/GD backends are not available.

`size` and `dpi` control rendered dimensions; raster output defaults to 96 DPI.
Pixel limits apply to the scaled raster before allocation. Plain output keeps
coordinates in inches and reports the requested size scale separately.
