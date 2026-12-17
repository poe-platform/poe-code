# sha512sum

Verify a delivery against its SHA-512 checksums. `sha512sum` produces and checks manifests for virtual files, letting a release or archival workflow identify changed bytes before it consumes them.

Standard and BSD-style tagged output let the result fit the checksum convention used by the next system.

```mermaid
flowchart LR
    Need["Files with a SHA-512 delivery manifest"] --> Action["sha512sum: check the recorded bytes"]
    Action --> Result["Per-file integrity results"]
```

| Task              | Command                       |
| ----------------- | ----------------------------- |
| Hash an artifact  | `sha512sum archive.bin`       |
| Verify a manifest | `sha512sum -c SHA512SUMS`     |
| Use tagged output | `sha512sum --tag archive.bin` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sha512sumCommands } from "@poe-platform/safe-bash/commands/sha512sum";

shell.use(sha512sumCommands());
const result = await shell.exec("sha512sum archive.bin");
console.log(result.stdout);
```

## Behavior and limits

Each digest has 128 hexadecimal characters. Verification supports quiet, status-only, strict, warning and ignore-missing options. Manifest filenames preserve non-UTF-8 bytes when the filesystem supports them. Filename length limits come from the filesystem. Resource quotas are unlimited unless configured.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
