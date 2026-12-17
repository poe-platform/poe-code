# svgo

Remove unnecessary SVG content before publishing an asset. `svgo` applies the SVGO 4 default preset: inline and minify styles, clean IDs and colors, remove redundant attributes, convert shapes, merge paths, and simplify transforms.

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

A file is optimized in place unless an output is selected; stdin and string inputs write to stdout. The optimizer uses a browser runtime without host filesystem or network access, preserves the XML nesting limit, and does not expand DTD entities. It is not a sanitizer. Precision accepts 0–15 and multipass runs at most ten passes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
