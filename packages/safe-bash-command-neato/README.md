# neato

Make a network of relationships visible when a top-to-bottom dependency chart is not the natural view. `neato` uses a deterministic spring layout for DOT graphs, helping readers see how entities connect without manually assigning their positions.

Export an image for a report or geometry for a graph display in your application.

```mermaid
flowchart LR
    Input["A network of related entities in DOT"] --> Action["Arrange connected nodes with spring layout"]
    Action --> Result["A relationship map readers can explore"]
```

| Task            | Use                                    |
| --------------- | -------------------------------------- |
| Render SVG      | `neato -Tsvg /graph.dot -o /graph.svg` |
| Render PNG      | `neato -Tpng /graph.dot -o /graph.png` |
| Export geometry | `neato -Tjson /graph.dot`              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { neatoCommands } from "@poe-platform/safe-bash/commands/neato";

shell.use(neatoCommands());
const result = await shell.exec("neato -Tsvg /graph.dot -o /graph.svg");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

The engine separates node boxes and includes nested cluster frames and self-loops in its canvas. It shares dot's output formats and attributes: SVG, PDF, PNG, JPEG, WebP, DOT/xdot, plain/plain-ext, JSON (`json`, `json0`, `dot_json`, `xdot_json`), PostScript (`ps`, `ps2`, `eps`), and image maps (`cmap`, `cmapx`, `cmapx_np`, `imap`, `imap_np`, `ismap`). `json0` omits generated drawing instructions; `dot_json` and `xdot_json` retain input attributes without adding layout geometry. PostScript uses built-in Latin-1 fonts. Image maps keep diagram links and use raster size/DPI settings. Without `-T`, it writes attributed DOT. Use `-n` to route edges between supplied node positions in points, or `-n2` to retain supplied edge splines too. `-s` treats ordinary input positions as points; `-sN` sets the input units per inch. Flags such as `-Npin` set an attribute to `true`. JSON uses Graphviz objects, integer edge endpoints, and drawing operations; DOT includes node and edge geometry. Portable spring layout is deterministic but does not promise native Graphviz coordinates or identical images. Configure byte, graph-size, pixel, and layout-work limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
