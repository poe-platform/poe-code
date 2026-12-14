# pdftoppm

Make previews and page images from PDF files. Render selected pages to PNG, JPEG, TIFF, or portable bitmap formats without installing a Poppler executable.

```mermaid
flowchart LR
    Input["PDF pages"] --> Command["pdftoppm"]
    Command --> Output["Raster previews or SVG via pdftocairo"]
```

| Task                       | Command                                                |
| -------------------------- | ------------------------------------------------------ |
| Render PNG pages           | `pdftoppm -png -r 150 report.pdf page`                 |
| Render just the first page | `pdftoppm -png -f 1 -l 1 -singlefile report.pdf cover` |
| Render grayscale pages     | `pdftoppm -gray report.pdf page`                       |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdftoppmCommands } from "@poe-platform/safe-bash/commands/pdftoppm";

shell.use(pdftoppmCommands());
const result = await shell.exec("pdftoppm -png -r 150 report.pdf page");
console.log(result.stdout);
```

## Behavior and limits

The plugin registers `pdftoppm` and `pdftocairo`. Input files and output prefixes belong to the shell filesystem. Set input, output and rendering limits for large documents; rendering support is the PDF engine’s supported profile, not a promise of complete Poppler parity.

Use `-f` / `-l` to select pages, `-scale-to` to constrain dimensions, and `-singlefile` to omit the page suffix. A configured filesystem supplies scratch and output storage. Memory-backed storage still holds those files in RAM. Image caches inherit SafeFS’s storage-cache budget and spill through the filesystem. Exhausted filesystem space returns status 1; failed publication preserves an existing destination.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
