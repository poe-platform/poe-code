# rsvg-convert

Convert vector diagrams into files you can display or share. Produce PDF or PNG from supported SVG shapes, paths, groups, transforms, and text.

```mermaid
flowchart LR
    Input["SVG document"] --> Command["rsvg-convert"]
    Command --> Output["PNG or vector PDF"]
```

| Task                | Command                                          |
| ------------------- | ------------------------------------------------ |
| Render a PNG        | `rsvg-convert -f png diagram.svg -o diagram.png` |
| Create a vector PDF | `rsvg-convert -f pdf diagram.svg -o diagram.pdf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { rsvgConvertCommands } from "@poe-platform/safe-bash/commands/rsvg-convert";

shell.use(rsvgConvertCommands());
const result = await shell.exec("rsvg-convert -f png diagram.svg -o diagram.png");
console.log(result.stdout);
```

## Behavior and limits

PNG uses 96 DPI and PDF keeps supported shapes and text as vectors. Default limits are 4 MiB input, 10,000 SVG elements and 16 million pixels. Advanced SVG and CSS features are outside the supported profile; output directories must exist.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
