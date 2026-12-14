# pdfunite

Combine PDF documents in the order you choose. Keep page dimensions, rotation, text, images, fonts, and annotations when building a single deliverable.

```mermaid
flowchart LR
    Input["Ordered PDF files"] --> Command["pdfunite"]
    Command --> Output["Combined PDF"]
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

Encrypted inputs are rejected. Document information metadata is omitted; outlines, page labels and embedded attachments are preserved, with the first attachment of each name winning.

Configure `limits.maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` for explicit quotas. Omitted limits inherit the PDF engine defaults without imposing command-level file, page, or object quotas; the shell input budget still applies. Destination publication requires the filesystem’s retained staging and atomic publication capabilities.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
