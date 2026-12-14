# zfgrep

Find an exact message or identifier inside archived logs without treating its punctuation as pattern syntax. `zfgrep` searches literal strings in gzip or plain files, saving both an extraction step and the work of escaping a copied message.

Use it for request IDs, paths, and diagnostic text taken directly from another system.

```mermaid
flowchart LR
    Need["Copied identifier and archived logs"] --> Action["zfgrep: match the literal text"]
    Action --> Result["Occurrences of the exact message"]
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
