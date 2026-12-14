# pdfinfo

Find out what is inside a PDF before processing it. Inspect metadata, page geometry, encryption, fonts, attachments, links, and structure without rendering the pages.

```mermaid
flowchart LR
    Input["PDF document"] --> Command["pdfinfo"]
    Command --> Output["Metadata, geometry and document inventory"]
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

Use `-url` for links, `-js` for JavaScript actions, `-struct` for structure, and `-custom` for custom metadata. `pdffonts -subst` reports unresolved substitute fonts rather than searching system fonts. Password-protected inputs accept `-upw` or `-opw`. Attachment extraction reduces embedded filenames to their final path component.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
