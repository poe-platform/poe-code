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

Outputs include SVG, PNG, JPEG, WebP, JSON geometry, positioned or canonical DOT, plain text, and vector PDF. `-G`, `-N`, and `-E` set graph, node, and edge attributes. `-Kdot` and `-Kneato` choose layered or spring layout.

Layouts are deterministic portable implementations, not byte-identical native Graphviz output. Limits bound bytes, nodes, edges, raster pixels, and estimated layout work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
