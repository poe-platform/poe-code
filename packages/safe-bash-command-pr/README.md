# pr

Turn raw command output into a report people can scan. `pr` adds pages, headers, numbering, or columns, making long text listings easier to review without first moving them into a document editor.

Use side-by-side files for a compact comparison, or paginate a single stream for a plain-text handoff.

```mermaid
flowchart LR
    Need["Long plain-text listing"] --> Action["pr: arrange pages and columns"]
    Action --> Result["Readable text report"]
```

| Task                       | Command            |
| -------------------------- | ------------------ |
| Format a text report       | `pr report.txt`    |
| Print without page headers | `pr -t report.txt` |
| Arrange two columns        | `pr -2 report.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { prCommands } from "@poe-platform/safe-bash/commands/pr";

shell.use(prCommands());
const result = await shell.exec("pr report.txt");
console.log(result.stdout);
```

## Behavior and limits

All input comes from the shell filesystem or stdin. Configure command limits for output and processing work when formatting untrusted or large text.

Locale environment variables do not prevent processing. Custom header dates (`-D`) use `LC_ALL`, then `LC_TIME`, then `LANG`; the bundled calendar locale data supplies translated names and date formats, with C formatting for unknown locales. Header dates follow `TZ` (UTC by default), including IANA zones and POSIX timezone rules. UTF-8 header titles and filenames align by display width. Column balancing and custom padding can retain additional data, so set finite layout and buffering quotas for large reports.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
