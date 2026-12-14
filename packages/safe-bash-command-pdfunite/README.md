# pdfunite

Deliver a cover, report, and appendices as one PDF. `pdfunite` combines documents in the order you specify, removing the need for recipients to open several files and reconstruct the intended reading order.

Use it when the pages are already complete and only need assembly. Page dimensions, rotation, text, images, fonts, and annotations remain part of the combined document.

```mermaid
flowchart LR
    Need["Cover, report, and appendices"] --> Action["pdfunite: combine in delivery order"]
    Action --> Result["One PDF for the recipient"]
```

| Task              | Command                                                  |
| ----------------- | -------------------------------------------------------- |
| Merge two PDFs    | `pdfunite first.pdf second.pdf combined.pdf`             |
| Assemble a report | `pdfunite cover.pdf report.pdf appendix.pdf release.pdf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdfuniteCommands } from "@poe-platform/safe-bash/commands/pdfunite";

shell.use(pdfuniteCommands());
const result = await shell.exec("pdfunite first.pdf second.pdf combined.pdf");
console.log(result.stdout);
```

## Behavior and limits

All operands use the virtual filesystem. Copying uses retained input ranges and caller-backed scratch storage before atomic publication; large jobs need an external backend.

Encrypted inputs are rejected. Document information metadata is omitted; bookmark hierarchies, page labels and embedded attachments are preserved, with the first attachment of each name winning. Bookmarks keep their source tree order, view modes, coordinates and zoom while targeting the corresponding merged pages, including repeated inputs and named destinations. Logical structure tags and their page/annotation relationships are merged with unique parent indices, including repeated inputs. Unsupported structures (such as ID trees, cross-element references, marked content in separate streams, or collisions between class names) are rejected before the destination is replaced.

Configure `limits.maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` for explicit quotas. Omitted limits inherit the PDF engine defaults without imposing command-level file, page, or object quotas; the shell input budget still applies. Destination publication requires the filesystem’s retained staging and atomic publication capabilities.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
