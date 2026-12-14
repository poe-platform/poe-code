# pr

Format plain text into readable pages and columns. Use page headers, line numbering, or side-by-side files to prepare reports from shell output.

```mermaid
flowchart LR
    Input["Text files or stdin"] --> Command["pr"]
    Command --> Output["Paginated or columnar text"]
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

Supported locales are `C`, `POSIX`, `C.UTF-8`, and `C.utf8`; header dates use UTC. Column balancing and custom padding can retain additional data, so set finite layout and buffering quotas for large reports.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
