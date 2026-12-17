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
| Load a config          | `svgo diagram.svg --config svgo.config.mjs`         |
| List plugins           | `svgo --show-plugins`                               |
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

SVGO 4 configs select built-in plugins, preset overrides, parameters, and custom visitor plugins. Without `--config`, discovery searches the current virtual directory and its parents for `svgo.config.js`, `svgo.config.mjs`, then `svgo.config.cjs`. Relative imports resolve from the config file; command-line precision and formatting take precedence.

```js
// svgo.config.mjs in the shell filesystem
export default {
  plugins: [
    { name: "preset-default", params: { overrides: { removeMetadata: false } } },
    { name: "removeAttrs", params: { attrs: "data-editor-*" } }
  ]
};
```

Files are optimized in place unless outputs are selected; stdin and string inputs write to stdout. Multiple `-i` inputs pair with multiple `-o` outputs, with remaining inputs optimized in place. A single output directory (existing or ending in `/`) receives each input's basename. Folder inputs select `.svg` files case-insensitively; `-r` includes subfolders and preserves their paths in the output folder. `--exclude` accepts bounded regular-expression patterns matched against filenames, not directory paths. Directory symlinks are not traversed.

Input and output byte limits cover the entire batch. `limits.maxEntries` defaults to 10,000 and bounds explicit inputs and scanned directory entries; exclusion matching shares `maxLayoutCost`. Folder discovery finishes before writes begin. Processing stops on the first error, retaining any files already optimized. Configs and plugins run in QuickJS with the shell’s virtual filesystem, never the host filesystem. Each SVG optimization is limited to 64 MiB of guest memory, one second of active CPU time, and five seconds elapsed. Config modules respect the input file byte limit; output respects the configured output byte limit. XML nesting remains limited to 256 elements, and internal DTD subsets are rejected. It is not a sanitizer. Precision accepts 0–15 and multipass runs at most ten passes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
