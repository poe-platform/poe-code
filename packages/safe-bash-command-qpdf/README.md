# qpdf

Check a PDF before handing it to another tool, or rewrite its structure for the next stage of a workflow. `qpdf` inspects objects, pages, and encryption without rendering the document, giving scripts a way to diagnose problems or prepare a usable copy.

Use it to validate an incoming file, decrypt a document with its password, or select and reorganize pages while controlling the output structure.

```mermaid
flowchart LR
    Need["PDF needing inspection or preparation"] --> Action["qpdf: check or rewrite structure"]
    Action --> Result["Diagnostics or a prepared document"]
```

| Task               | Command                                                     |
| ------------------ | ----------------------------------------------------------- |
| Check a document   | `qpdf --check report.pdf`                                   |
| Join page streams | `qpdf input.pdf --coalesce-contents output.pdf`             |
| Recompress Flate streams | `qpdf input.pdf --recompress-flate output.pdf`      |
| Count pages        | `qpdf --show-npages report.pdf`                             |
| Select pages       | `qpdf report.pdf --pages --file=. --range=5,1 --file=appendix.pdf --range=3-1 -- selected.pdf` |
| Decrypt a document | `qpdf --password=example --decrypt encrypted.pdf plain.pdf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { qpdfCommands } from "@poe-platform/safe-bash/commands/qpdf";

shell.use(qpdfCommands());
const result = await shell.exec("qpdf --check report.pdf");
console.log(result.stdout);
```

## Behavior and limits

Set `limits.maxInputBytes`, `maxOutputBytes`, and `maxArgumentBytes` for finite quotas. `limits.maxMemoryBytes` also bounds cooperating working allocations and shares the shell’s memory allowance; it is separate from filesystem backing and total process memory. Use `--password-file` when the password should be read from the virtual filesystem instead of command arguments. Transformations stage output before publication. JSON v2 roundtrips preserve binary PDF names and dictionary keys using qpdf’s `n:/` byte-escape syntax.

Within `--pages`, a source’s `--password=...` may appear before or after its range: `qpdf report.pdf --pages . 1 appendix.pdf 2 --password=example -- selected.pdf`.

`--replace-input` keeps the exact original bytes in `<input>.~qpdf-orig` when a rewrite succeeds with warnings, replacing any older backup. `--no-warn` and `--warning-exit-0` still preserve and announce that backup. Clean rewrites leave existing backups unchanged; failed rewrites preserve the input and backup.

`--recompress-flate` intentionally decodes and recompresses existing Flate streams when stream compression is enabled. It preserves decoded data and respects `--decode-level`; `--decode-level=none` and `--stream-data=preserve` keep those streams encoded as supplied.

Repeated `--rotate=angle:range` options keep the last angle for each range string, then apply distinct range strings in lexical order. Repeated pages within one range still accumulate relative rotations: `--rotate=+90:1,1` turns page 1 by 180 degrees.

`--split-pages` accepts tagged PDFs and drops document-level structure tags, including when a group contains the entire document. Page content and annotations are retained; the split files do not preserve the input’s accessibility structure.

Use `-` for PDF stdin/stdout, `@args.txt` for one argument per line, and `--show-object` with raw or filtered stream output to inspect bytes. `--encrypt user owner 256 --` creates AES-256 output; 40- and 128-bit RC4 output requires `--allow-weak-crypto`. Use `--copy-encryption=source.pdf --encryption-file-password=secret` to reuse a source’s encryption settings. `--password-mode=hex-bytes` accepts hexadecimal output passwords, and `--password-is-hex-key` reads an input using the file key supplied by `--password`. Add `--show-encryption-key` to encryption or JSON inspection to include that key. Caller-backed staging reduces large-buffer requirements but does not eliminate all parser memory.

`--split-pages=N` resolves named links to explicit destinations. Links whose targets stay in the same output group keep their page and view coordinates; targets in other groups become null page references. URI links, remote-file destinations, and action chains retain their behavior.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
