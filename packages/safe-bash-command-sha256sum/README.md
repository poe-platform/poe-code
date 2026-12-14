# sha256sum

Compute SHA-256 digests of virtual files and streams. Create portable integrity manifests and verify downloaded or generated artifacts.

```mermaid
flowchart LR
    Input["Files or byte stream"] --> Command["sha256sum"]
    Command --> Output["SHA-256 digest or verification result"]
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

Checksums use raw input bytes from the supplied filesystem or stdin. The command factory accepts an optional input-byte limit.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
