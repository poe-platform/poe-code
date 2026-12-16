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

`-v` prints the Poppler-compatible version and copyright header. `-h`, `-help`, `--help`, and `-?` also list the options. Options are recognized anywhere before `--`; `-v` takes precedence over help. Other arguments, including `--version`, are filenames. Diagnostics use stderr; help and version exit successfully, while missing file operands exit with status 99.

All operands use the virtual filesystem. Copying uses retained input ranges and caller-backed scratch storage before atomic publication; large jobs need an external backend.

Output intents retain the first document’s ICC profiles and compare condition identifiers across later inputs, with Poppler-compatible warnings for mismatches.

Encrypted inputs are rejected. Document information metadata is omitted; bookmark hierarchies, page labels, catalog name trees and embedded attachments are preserved, with the first value of each name winning. Named destinations target the corresponding merged pages, and JavaScript entries are retained as data without execution. Bookmarks keep their source tree order, view modes, coordinates and zoom while targeting the corresponding merged pages, including repeated inputs and named destinations. As in Poppler pdfunite, the output omits the logical structure catalog and XFA forms; these entries do not prevent rendered pages from being combined.

Configure `limits.maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` for explicit quotas. Omitted limits inherit the PDF engine defaults without imposing command-level file, page, or object quotas; the shell input budget still applies. Destination publication requires the filesystem’s retained staging and atomic publication capabilities.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
