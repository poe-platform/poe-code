# dot

Turn DOT graph descriptions into diagrams and layout data. Draw dependency trees, process graphs, and other directed structures entirely through virtual files and streams.

```mermaid
flowchart LR
    Input["DOT graph"] --> Command["dot"]
    Command --> Output["SVG, raster image, PDF or layout"]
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

Outputs include SVG, PNG, JPEG, WebP, JSON geometry, positioned or canonical DOT, plain text, and vector PDF. `-G`, `-N`, and `-E` set graph, node, and edge attributes. `-Kdot` and `-Kneato` choose layered or spring layout.

Layouts are deterministic portable implementations, not byte-identical native Graphviz output. Limits bound bytes, nodes, edges, raster pixels, and estimated layout work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
