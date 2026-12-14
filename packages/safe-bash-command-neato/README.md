# neato

Lay out DOT graphs with a deterministic spring layout. Draw network-like relationships and export an image or geometry using the same virtual-file interface as dot.

```mermaid
flowchart LR
    Input["DOT relationship graph"] --> Command["neato"]
    Command --> Output["Spring-layout diagram"]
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

The engine separates node boxes and includes nested cluster frames and self-loops in its canvas. It shares dot's output formats and attributes. Portable spring layout is deterministic but does not promise native Graphviz coordinates or identical images. Configure byte, graph-size, pixel, and layout-work limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
