# pdfinfo

Find out whether a PDF is ready for the next step before rendering or converting it. `pdfinfo` exposes page geometry, encryption, metadata, fonts, and attachments, giving an ingestion workflow facts it can use to choose how to handle the document.

Use the accompanying font and attachment commands to investigate missing text, inventory embedded files, or identify pages with unexpected dimensions.

```mermaid
flowchart LR
    Need["Incoming PDF with unknown properties"] --> Action["Inspect pages, fonts, and attachments"]
    Action --> Result["Facts for routing or diagnosing the document"]
```

| Task                   | Command                             |
| ---------------------- | ----------------------------------- |
| Inspect a document     | `pdfinfo -box -isodates report.pdf` |
| Read embedded metadata | `pdfinfo -meta report.pdf`          |
| List fonts             | `pdffonts report.pdf`               |
| List attachments       | `pdfdetach -list report.pdf`        |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { pdfinfoCommands } from "@poe-platform/safe-bash/commands/pdfinfo";

shell.use(pdfinfoCommands());
const result = await shell.exec("pdfinfo -box -isodates report.pdf");
console.log(result.stdout);
```

## Behavior and limits

`pdfinfoCommands()` also registers `pdfunite`, `pdfseparate`, `pdffonts`, and `pdfdetach`. Image extraction and rendering have separate plugins. Large inputs need a filesystem with retained reads and scratch storage; a memory filesystem still stores bytes in RAM. `pdfinfo`, `pdffonts`, and `pdfdetach` share the shell’s `maxMemoryBytes` allowance across cooperating input, index, sorting, and output storage.

Page sizes and `-box` rectangles use normalized corners, with CropBox, BleedBox, TrimBox, and ArtBox clipped to MediaBox. `pdfinfo -box -f 2 report.pdf` prints the five boxes for page 2; add `-l` to report a page range with sizes and rotations. Inspection leaves the PDF bytes unchanged. `pdfinfo -enc` and `pdfdetach -list -enc` write metadata values and attachment names in UTF-8, ASCII7, Latin1, UCS-2 (big-endian, without a BOM), Symbol, or ZapfDingbats. Labels and line endings remain ASCII. Buffered inspection APIs expose non-UTF-8 output in `stdoutBytes`.

Use `-url` for links (relative targets use the catalog URI Base without decoding URI octets), `-js` for JavaScript actions, `-struct` for structure, and `-custom` for custom metadata. With `-js`, `-f` and `-l` select page and annotation actions; document and field actions remain included. Omitted bounds include all pages. Script strings and streams use PDFDocEncoding or their Unicode BOM, including compressed streams; `-js` prints the decoded source without executing it. `pdffonts -subst` reports unresolved substitute fonts rather than searching system fonts. A font resource that cannot resolve to a dictionary makes `pdffonts` report an error and exit nonzero; ordinary `pdfinfo` metadata inspection remains available. Password-protected inputs accept `-upw` or `-opw`. `pdfdetach -list` reads attachment metadata without decoding payloads; `-save` and `-savefile` decode only the selected attachment. `-saveall` validates all payloads before publishing files. Attachment extraction reduces embedded filenames to their final path component. Numbered entries sort by the original embedded-file name-tree key bytes, including nested trees and unsorted keys; displayed filenames do not affect numbering. Page attachments follow page and annotation order. Like Poppler, `pdfdetach` ignores catalog and page associated-file (`AF`) entries unless the files also appear in the embedded-file name tree or a file-attachment annotation. Distinct attachments keep separate numbered entries even when filenames match. `-savefile` selects the first match; `-saveall` overwrites colliding output paths in list order.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
