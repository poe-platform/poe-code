# dot

Turn a list of dependencies or process steps into a diagram a reader can follow. `dot` lays out directed relationships from DOT source, so a workflow can generate an architecture or dependency image without manually positioning every node.

Export an image for documentation or geometry for an application that will display the graph itself.

```mermaid
flowchart LR
    Input["Dependencies or process relationships in DOT"] --> Action["Arrange directed nodes and connections"]
    Action --> Result["A diagram that explains the structure"]
```

| Task                   | Use                                          |
| ---------------------- | -------------------------------------------- |
| Render SVG             | `dot -Tsvg /graph.dot -o /graph.svg`         |
| Render PNG             | `dot -Tpng /graph.dot -o /graph.png`         |
| Export geometry        | `dot -Tjson /graph.dot`                      |
| Arrange circularly     | `dot -Kcirco -Tsvg /graph.dot -o /graph.svg` |
| Export an SVG fragment | `dot -Tsvg_inline /graph.dot`                |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dotCommands } from "@poe-platform/safe-bash/commands/dot";

shell.use(dotCommands());
const result = await shell.exec("dot -Tsvg /graph.dot -o /graph.svg");
console.log(result.exitCode, result.stdout);
```

Hosts can pass `dotCommands({ drawingStyle })`, where `drawingStyle` exposes a readonly `styleSvg(svg: string): string` function. It styles SVG output and SVG intermediates for PDF/raster conversion; omitting it preserves the original output. Styled bytes count toward the command's output limits before any files are written.

## Behavior and limits

The default output is attributed DOT with layout geometry. Use `-Tformat` to select an output:

| Output                      | Formats                                                 |
| --------------------------- | ------------------------------------------------------- |
| SVG document or fragment    | `svg`, `svg_inline`                                     |
| Raster image                | `png`, `jpg`, `jpeg`, `webp`                            |
| Vector PDF                  | `pdf`                                                   |
| JSON                        | `json`, `json0`, `dot_json`, `xdot_json`                |
| Attributed or canonical DOT | `dot`, `gv` (alias for `dot`), `canon`                  |
| xdot drawing instructions   | `xdot`, `xdot1.2`, `xdot1.4`                            |
| Plain text geometry         | `plain`, `plain-ext` (includes ports)                   |
| PostScript                  | `ps`, `ps2`, `eps`                                      |
| Image map                   | `cmap`, `cmapx`, `cmapx_np`, `imap`, `imap_np`, `ismap` |
| XFig, PIC, POV-Ray, Tcl/Tk  | `fig`, `pic`, `pov`, `tk`                               |

Repeat `-T` and `-o` to write multiple formats; `-O` names output files automatically. `-y` inverts layout coordinates, `-v` reports the selected renderer, and `-q` suppresses warnings. Renderer selectors such as `-Tsvg:svg:core` use the available portable backend. `-G`, `-N`, and `-E` set graph, node, and edge attributes.

Use `-Klayout` to choose a layout:

| Layout          | Placement                                                                 |
| --------------- | ------------------------------------------------------------------------- |
| `dot` (default) | Layered directed graph                                                    |
| `neato`         | Spring layout                                                             |
| `fdp`           | Force-directed layout                                                     |
| `sfdp`          | Multilevel spring-electrical layout                                       |
| `circo`         | Circular blocks                                                           |
| `twopi`         | Concentric rings around a root                                            |
| `osage`         | Nested cluster packing                                                    |
| `patchwork`     | Area-weighted treemap; edges are not drawn                                |
| `nop`, `nop1`   | Supplied node positions; route edges without a spring solver              |
| `nop2`          | Supplied node positions; retain supplied edge splines and label positions |

The root graph's `layout` attribute takes precedence over `-K`. The `nop` modes require a finite `pos="x,y"` for every node, in points. `nop` and `nop1` may separate overlaps when `overlap=false`; `nop2` keeps relative placement and routes edges whose splines are missing. For example:

```sh
echo 'digraph { a [pos="0,0"]; b [pos="100,50"]; a -> b; }' | dot -Knop2 -Tsvg
```

This is a portable Graphviz profile supporting the selections above. Unsupported format or layout names fail before output is written. PostScript uses built-in Latin-1 fonts. Image maps retain links and use raster size/DPI settings; `_np` variants use rectangles. `json0` omits generated drawing instructions, while `dot_json` and `xdot_json` retain input attributes without adding layout geometry.

Layouts are deterministic portable implementations, not byte-identical native Graphviz output. Limits bound bytes, nodes, edges, raster pixels, and estimated layout work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
