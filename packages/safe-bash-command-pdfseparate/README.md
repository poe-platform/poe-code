# pdfseparate

Turn a PDF into individual page files. Extract a selected range for review, delivery, or downstream processing while retaining each page’s document metadata and references.

```mermaid
flowchart LR
    Input["Multi-page PDF"] --> Command["pdfseparate"]
    Command --> Output["One PDF per selected page"]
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

Page numbers are one-based. Multiple outputs require an integer filename pattern such as `%d` or `%03d`. An out-of-range final page can leave earlier successful outputs in place before status 99. Configure `limits.maxInputBytes`, `maxOutputBytes`, `maxPages`, and `maxObjects` for explicit quotas. Omitted limits inherit the PDF engine defaults without imposing command-level file, page, or object quotas; the shell input budget still applies.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
