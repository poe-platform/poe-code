# dot

Turn a list of dependencies or process steps into a diagram a reader can follow. `dot` lays out directed relationships from DOT source, so a workflow can generate an architecture or dependency image without manually positioning every node.

Export an image for documentation or geometry for an application that will display the graph itself.

```mermaid
flowchart LR
    Input["Dependencies or process relationships in DOT"] --> Action["Arrange directed nodes and connections"]
    Action --> Result["A diagram that explains the structure"]
```

| Task            | Use                                  |
| --------------- | ------------------------------------ |
| Render SVG      | `dot -Tsvg /graph.dot -o /graph.svg` |
| Render PNG      | `dot -Tpng /graph.dot -o /graph.png` |
| Export geometry | `dot -Tjson /graph.dot`              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { dotCommands } from "@poe-platform/safe-bash/commands/dot";

shell.use(dotCommands());
const result = await shell.exec("dot -Tsvg /graph.dot -o /graph.svg");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The default output is attributed DOT with layout geometry. Use `-T` for SVG, PNG, JPEG, WebP, JSON (`json`, `json0`, `dot_json`, `xdot_json`), PostScript (`ps`, `ps2`, `eps`), image maps (`cmap`, `cmapx`, `cmapx_np`, `imap`, `imap_np`, `ismap`), canonical DOT, xdot drawing instructions, plain text (including `plain-ext` ports), or vector PDF. Repeat `-T` and `-o` to write multiple formats; `-O` names output files automatically. `-y` inverts layout coordinates, `-v` reports the selected renderer, and `-q` suppresses warnings. Renderer selectors such as `-Tsvg:svg:core` use the available portable backend. `-G`, `-N`, and `-E` set graph, node, and edge attributes. `-Kdot` and `-Kneato` choose layered or spring layout.

This is an intentionally limited portable Graphviz profile. Only the formats listed above and the `dot`/`neato` layouts are supported. Other native layouts (`circo`, `fdp`, `sfdp`, `twopi`, `osage`, `patchwork`) are outside this profile and return an error before writing output. PostScript uses built-in Latin-1 fonts. Image maps retain links and use raster size/DPI settings; `_np` variants use rectangles. `json0` omits generated drawing instructions, while `dot_json` and `xdot_json` retain input attributes without adding layout geometry.

Layouts are deterministic portable implementations, not byte-identical native Graphviz output. Limits bound bytes, nodes, edges, raster pixels, and estimated layout work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
