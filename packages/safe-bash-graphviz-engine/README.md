# Graph layouts for Safe Bash

Turn DOT graph descriptions into diagrams through Safe Bash’s `dot` and `neato` commands. The engine connects DOT parsing, graph layout, and rendering so applications can generate dependency diagrams and relationship maps from virtual files.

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

The supported layout and output profile is defined by the command implementation; this is not a promise of full native Graphviz compatibility. `GraphvizLimits` controls graph and rendering work.

See [Graphviz AST](../graphviz-ast/README.md) for structured graph editing.
