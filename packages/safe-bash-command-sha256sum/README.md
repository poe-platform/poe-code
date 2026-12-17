# sha256sum

Detect whether a downloaded or generated file still has the expected bytes. `sha256sum` creates a checksum manifest that a later step can verify, so a handoff can check file integrity without comparing every file manually.

Use the same command for individual streams and collections of virtual files. Verification reports which entries match the recorded digests.

```mermaid
flowchart LR
    Need["Artifacts prepared for a handoff"] --> Action["sha256sum: record or verify digests"]
    Action --> Result["An integrity check for the received bytes"]
```

| Task              | Command                   |
| ----------------- | ------------------------- |
| Hash an artifact  | `sha256sum archive.bin`   |
| Verify a manifest | `sha256sum -c SHA256SUMS` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sha256sumCommands } from "@poe-platform/safe-bash/commands/sha256sum";

shell.use(sha256sumCommands());
const result = await shell.exec("sha256sum archive.bin");
console.log(result.stdout);
```

## Behavior and limits

Checksums use raw input bytes from the supplied filesystem or stdin. Manifest entries and byte-valued operands preserve non-UTF-8 filenames when the filesystem supports them. Filename length limits come from the filesystem. The command factory accepts an optional input-byte limit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
