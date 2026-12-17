# svgo

Remove unnecessary SVG content before publishing an asset. `svgo` applies the SVGO 4 default preset: inline and minify styles, clean IDs and colors, remove redundant attributes, convert shapes, merge paths, and simplify transforms.

Choose the optimizer settings for the result you need; geometry rounding and supported transformations remain part of the output tradeoff.

```mermaid
flowchart LR
    Need["Generated SVG with redundant content"] --> Action["svgo: apply selected optimizations"]
    Action --> Result["A more compact asset for delivery"]
```

| Task                   | Command                                             |
| ---------------------- | --------------------------------------------------- |
| Write a smaller file   | `svgo diagram.svg -o small.svg --multipass -p 2`    |
| Pretty-print output    | `svgo diagram.svg -o readable.svg --pretty`         |
| Optimize several files | `svgo a.svg b.svg -o optimized/`                    |
| Optimize a folder tree | `svgo -f assets -r --exclude '^draft' -o optimized` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { svgoCommands } from "@poe-platform/safe-bash/commands/svgo";

shell.use(svgoCommands());
const result = await shell.exec("svgo diagram.svg -o small.svg --multipass -p 2");
console.log(result.stdout);
```

## Behavior and limits

Files are optimized in place unless outputs are selected; stdin and string inputs write to stdout. Multiple `-i` inputs pair with multiple `-o` outputs, with remaining inputs optimized in place. A single output directory (existing or ending in `/`) receives each input's basename. Folder inputs select `.svg` files case-insensitively; `-r` includes subfolders and preserves their paths in the output folder. `--exclude` accepts bounded regular-expression patterns matched against filenames, not directory paths. Directory symlinks are not traversed.

Input and output byte limits cover the entire batch. `limits.maxEntries` defaults to 10,000 and bounds explicit inputs and scanned directory entries; exclusion matching shares `maxLayoutCost`. Folder discovery finishes before writes begin. Processing stops on the first error, retaining any files already optimized. The optimizer uses a browser runtime without host filesystem or network access, preserves the XML nesting limit, and does not expand DTD entities. It is not a sanitizer. Precision accepts 0–15 and multipass runs at most ten passes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
