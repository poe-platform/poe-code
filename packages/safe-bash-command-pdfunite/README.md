# pdfunite

Merge PDF documents in input order, retaining page dimensions, rotation, content, fonts, images, and annotations.

Available through `@poe-platform/safe-bash/commands/pdfunite`:

```ts
import { pdfuniteCommands } from "@poe-platform/safe-bash/commands/pdfunite";
shell.use(pdfuniteCommands());
await shell.exec("pdfunite first.pdf second.pdf combined.pdf");
```

Supports `-v`, `-h`, `-help`, and `--help`. At least one input file and a destination are required; a single input copies all its pages. Encrypted inputs are rejected.

Factories: `createPdfuniteCommand`, `createPdfuniteCommands`. Options accept `replace` and `limits`: `maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` (per input). Omitted limits inherit the PDF engine defaults, with no command-imposed file, page, or object quota; `Infinity` explicitly disables a quota. Explicit limits and the shell input budget still apply, independently of the bounded read caches and output chunks. Inputs open sequentially through retained range reads. Merge records and output staging use the shell filesystem, and output is published atomically in bounded chunks. Document information metadata is omitted, matching Poppler. Flattened outlines, page labels and embedded attachments are preserved (the first attachment of each name wins). Scratch storage uses `TMPDIR` or `/tmp`; provide external filesystem backing for large Worker jobs. The PDF engine is `@poe-code/pdf-ast`.
