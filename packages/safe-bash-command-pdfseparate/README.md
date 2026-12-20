# pdfseparate

Give a reviewer just the pages they need. `pdfseparate` turns a multipage PDF into individual page files, making it easier to distribute selected pages or send each page to a separate processing step.

Choose a range and a filename pattern; the command handles page numbering and extraction without requiring you to reopen and save each page manually.

```mermaid
flowchart LR
    Need["Long PDF and selected page range"] --> Action["pdfseparate: write numbered page files"]
    Action --> Result["Individual pages for review or processing"]
```

| Task                 | Command                                            |
| -------------------- | -------------------------------------------------- |
| Split every page     | `pdfseparate document.pdf page-%03d.pdf`           |
| Extract a page range | `pdfseparate -f 2 -l 5 document.pdf page-%03d.pdf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdfseparateCommands } from "@poe-platform/safe-bash/commands/pdfseparate";

shell.use(pdfseparateCommands());
const result = await shell.exec("pdfseparate document.pdf page-%03d.pdf");
console.log(result.stdout);
```

## Behavior and limits

Page numbers are one-based. Extracted pages retain their original effective page labels, including prefixes and Roman numerals, with label indices rebased to zero. Tagged pages retain their content and annotation tags, shared ancestors, and role metadata; tags and parent mappings for discarded pages are removed. Document metadata and encryption are preserved. Multiple outputs require exactly one page conversion: `%d` or `%02d` through `%09d`. Use `%%` for a literal percent sign. Invalid filename patterns fail before writing any output. An out-of-range final page can leave earlier successful outputs in place before status 99. Configure `limits.maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` for explicit quotas. Omitted limits inherit the PDF engine defaults without imposing command-level file, page, or object quotas; the shell input budget still applies. PDF reading, page copying, and output staging share the caller’s working-memory budget; insufficient memory refuses extraction before publishing staged pages, and reservations are released after success, failure, or cancellation.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
