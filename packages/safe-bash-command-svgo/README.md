# svgo

Remove unnecessary SVG content before publishing an asset. `svgo` can discard metadata, simplify supported structures, and compact geometry, helping generated diagrams take less space in a document or delivery bundle.

Choose the optimizer settings for the result you need; geometry rounding and supported transformations remain part of the output tradeoff.

```mermaid
flowchart LR
    Need["Generated SVG with redundant content"] --> Action["svgo: apply selected optimizations"]
    Action --> Result["A more compact asset for delivery"]
```

| Task                 | Command                                          |
| -------------------- | ------------------------------------------------ |
| Write a smaller file | `svgo diagram.svg -o small.svg --multipass -p 2` |
| Pretty-print output  | `svgo diagram.svg -o readable.svg --pretty`      |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { svgoCommands } from "@poe-platform/safe-bash/commands/svgo";

shell.use(svgoCommands());
const result = await shell.exec("svgo diagram.svg -o small.svg --multipass -p 2");
console.log(result.stdout);
```

## Behavior and limits

A file is optimized in place unless an output is selected; stdin and string inputs write to stdout. The optimizer is not a sanitizer. Precision accepts 0–15 and multipass runs at most ten passes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
