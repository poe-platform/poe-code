# Byte commands

Encode, inspect, checksum, compress, and copy byte streams through one command family.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Byte commands"]
    Work --> Output["Streams or virtual files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { byteCommands } from "@poe-platform/safe-bash";

shell.use(byteCommands());
```

Then run a command through `shell.exec()`:

```sh
printf hello | base64
```

The family accepts separate encoding, checksum, compression, and dd settings. These limits are not one shared shell-wide budget.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [base64](../../../../safe-bash-command-base64/README.md)
- [base32](../../../../safe-bash-command-base32/README.md)
- [basenc](../../../../safe-bash-command-basenc/README.md)
- [xxd](../../../../safe-bash-command-xxd/README.md)
- [od](../../../../safe-bash-command-od/README.md)
- [md5sum](../../../../safe-bash-command-md5sum/README.md)
- [sha1sum](../../../../safe-bash-command-sha1sum/README.md)
- [sha256sum](../../../../safe-bash-command-sha256sum/README.md)
- [gzip](../../../../safe-bash-command-gzip/README.md)
- [bzip2](../../../../safe-bash-command-bzip2/README.md)
- [xz](../../../../safe-bash-command-xz/README.md)
- [zstd](../../../../safe-bash-command-zstd/README.md)
- [dd](../../../../safe-bash-command-dd/README.md)
