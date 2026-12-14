# sha1sum

Compute SHA-1 digests of virtual files or streams. Use the command to read and verify existing SHA-1 checksum manifests.

```mermaid
flowchart LR
    Input["Files or byte stream"] --> Command["sha1sum"]
    Command --> Output["SHA-1 digest or verification result"]
```

| Task              | Command               |
| ----------------- | --------------------- |
| Hash a file       | `sha1sum archive.bin` |
| Verify a manifest | `sha1sum -c SHA1SUMS` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sha1sumCommands } from "@poe-platform/safe-bash/commands/sha1sum";

shell.use(sha1sumCommands());
const result = await shell.exec("sha1sum archive.bin");
console.log(result.stdout);
```

## Behavior and limits

Input is processed through the shell’s byte streams. SHA-1 is retained for compatibility with existing checksums; use SHA-256 or SHA-512 when choosing a digest for new integrity workflows.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
