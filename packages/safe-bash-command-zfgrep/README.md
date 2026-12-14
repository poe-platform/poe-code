# zfgrep

Search compressed or plain files for literal strings. Use fixed-string matching to find punctuation-heavy identifiers or exact log messages.

```mermaid
flowchart LR
    Input["Gzip or plain text plus literal"] --> Command["zfgrep"]
    Command --> Output["Matching lines"]
```

| Task              | Command                                 |
| ----------------- | --------------------------------------- |
| Find literal text | `zfgrep 'request.failed' app.log.gz`    |
| Show line numbers | `zfgrep -n 'request.failed' app.log.gz` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { zfgrepCommands } from "@poe-platform/safe-bash/commands/zfgrep";

shell.use(zfgrepCommands());
const result = await shell.exec("zfgrep 'request.failed' app.log.gz");
console.log(result.stdout);
```

## Behavior and limits

Uses fixed-string grep behavior with a cumulative `maxDecodedBytes` limit. Traversal and NUL-delimiter limitations follow the zgrep profile.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
