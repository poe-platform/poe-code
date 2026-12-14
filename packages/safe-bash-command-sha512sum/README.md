# sha512sum

Create and verify SHA-512 checksums for virtual files. Produce standard manifests or BSD-style tagged output for artifact integrity workflows.

```mermaid
flowchart LR
    Input["Files or byte stream"] --> Command["sha512sum"]
    Command --> Output["SHA-512 digest or verification result"]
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

Each digest has 128 hexadecimal characters. Verification supports quiet, status-only, strict, warning and ignore-missing options. Resource quotas are unlimited unless configured.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
