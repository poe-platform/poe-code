# qpdf

Inspect and transform PDF structure without rendering pages. Check documents, change encryption, select pages, and control how objects and streams are written.

```mermaid
flowchart LR
    Input["PDF and transformation options"] --> Command["qpdf"]
    Command --> Output["Diagnostics or rewritten PDF"]
```

| Task               | Command                                                     |
| ------------------ | ----------------------------------------------------------- |
| Check a document   | `qpdf --check report.pdf`                                   |
| Count pages        | `qpdf --show-npages report.pdf`                             |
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

Set `limits.maxInputBytes`, `maxOutputBytes`, and `maxArgumentBytes` for finite quotas. `limits.maxMemoryBytes` also bounds cooperating working allocations and shares the shell’s memory allowance; it is separate from filesystem backing and total process memory. Use `--password-file` when the password should be read from the virtual filesystem instead of command arguments. Transformations stage output before publication.

Use `-` for PDF stdin/stdout, `@args.txt` for one argument per line, and `--show-object` with raw or filtered stream output to inspect bytes. `--copy-encryption` and `--encryption-file-password` are unsupported and fail before processing. Caller-backed staging reduces large-buffer requirements but does not eliminate all parser memory.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
