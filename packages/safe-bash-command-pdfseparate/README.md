# pdfseparate

Split a PDF into one file per page, or extract a selected page range. Outputs retain XMP metadata, tagged-PDF structure, page labels, and other catalog entries, with references limited to the selected page. Each output preserves the source document information, including creation and modification dates, custom fields, and the original Producer when present. For encrypted PDFs that open without a password, each output retains the original encryption, owner password, and permission restrictions.

Available through `@poe-platform/safe-bash/commands/pdfseparate`:

```ts
import { pdfseparateCommands } from "@poe-platform/safe-bash/commands/pdfseparate";
shell.use(pdfseparateCommands());
await shell.exec("pdfseparate -f 2 -l 5 document.pdf page-%03d.pdf");
```

Supports `-v`, `-h`, `-help`, and `--help`. Page numbers are one-based. If `-l` exceeds the page count, existing pages in the range are written before reporting the first missing page and exiting with status 99. Multiple pages require an integer destination pattern such as `%d` or `%03d`; `%%` produces a literal percent sign.

Factories: `createPdfseparateCommand`, `createPdfseparateCommands`. Options accept `replace` and `limits`: `maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` (per input). Omitted limits inherit the PDF engine defaults, with no command-imposed file, page, or object quota; `Infinity` explicitly disables a quota. Explicit limits and the shell input budget still apply, independently of the bounded read caches and output chunks. All I/O uses the shell filesystem; the PDF engine is `@poe-code/pdf-ast`. Input is retained for range reads, and copied pages stream to caller-backed scratch storage before atomic output publication. `TMPDIR` selects the scratch directory. Use an external filesystem backend for large files; memory-backed filesystems keep their stored contents in RAM.
