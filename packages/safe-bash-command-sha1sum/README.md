# sha1sum

Check files against an existing SHA-1 manifest without translating its format. `sha1sum` computes and verifies the expected digests, making it useful when a legacy archive or upstream process already supplies SHA-1 checksums.

Use the check result to identify files whose bytes differ from that manifest. Keep the algorithm’s security limitations in mind when choosing a format for new integrity workflows.

```mermaid
flowchart LR
    Need["Files and an existing SHA-1 manifest"] --> Action["sha1sum: recompute and compare"]
    Action --> Result["Matches and byte changes to investigate"]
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
