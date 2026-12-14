# diffpdf

Find PDF pages whose text or layout changed. Compare extracted document content instead of serialization details such as object numbering.

```mermaid
flowchart LR
    Input["Two PDF documents"] --> Command["diffpdf"]
    Command --> Output["Changed-page report"]
```

| Task                      | Use                                  |
| ------------------------- | ------------------------------------ |
| Compare page text         | `diffpdf --text /old.pdf /new.pdf`   |
| Compare text and geometry | `pdfdiff --layout /old.pdf /new.pdf` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { diffpdfCommands } from "@poe-platform/safe-bash/commands/diffpdf";

shell.use(diffpdfCommands());
const result = await shell.exec("diffpdf --text /old.pdf /new.pdf");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Both `diffpdf` and `pdfdiff` accept two virtual paths. Text mode compares extracted text per page; layout mode adds MediaBox and visible CropBox bounds, UserUnit scale, rotation, word bounds, and font geometry. Inherited page boxes are resolved; an absent CropBox defaults to MediaBox and is clipped to it. Box origins are significant. Images and arbitrary vector changes are outside this comparison; it is not a pixel-difference tool. Exit status is 0 for equality, 1 for differences, and 2 for invalid input. Defaults allow 32 MiB cumulative input and 1,000 pages per document.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
