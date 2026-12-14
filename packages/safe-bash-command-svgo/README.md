# svgo

Reduce SVG size before storing or sharing it. Remove metadata, compact paths, simplify groups, and round geometry within the supported optimizer profile.

```mermaid
flowchart LR
    Input["SVG source"] --> Command["svgo"]
    Command --> Output["Optimized SVG"]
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
