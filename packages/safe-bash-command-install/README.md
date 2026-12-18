# install

Put a generated file where the next workflow step expects it, with its permissions and parent directories prepared. `install` combines these setup operations for virtual application layouts, saving the caller from coordinating separate copy, directory, and mode commands.

Use it when staging an executable script or configuration file whose destination layout is part of the result.

```mermaid
flowchart LR
    Input["A generated script or configuration file"] --> Action["Create parents, copy, and set the chosen mode"]
    Action --> Result["A prepared file at its destination"]
```

| Task                        | Use                                     |
| --------------------------- | --------------------------------------- |
| Create parents and set mode | `install -D -m 640 /source /app/config` |
| Create directories          | `install -d /app/data`                  |
| Preserve timestamps         | `install -p /source /copy`              |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { installCommands } from "@poe-platform/safe-bash/commands/install";

shell.use(installCommands());
const result = await shell.exec("install -D -m 640 /source /app/config");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`-D` creates parents, `-m` sets permissions, and `-p` preserves timestamps. Backup and comparison options control replacement behavior. `-C` skips matching files only when ownership can be verified using explicit owner/group options or the plugin's `identity: { uid, gid }`. Without caller or destination ownership metadata, it copies the file. Operand paths, target directories, and backup names preserve Unix filename bytes, including names that are not valid UTF-8. The destination remains inside the supplied virtual filesystem.

`install -d -m755` (or `-m0755`) and symbolic assignments such as `-m u=rwx,g=rx,o=rx` preserve existing directory set-user-ID and set-group-ID bits. Use `-m00755` to clear both, or explicitly remove them with `u-s` or `g-s`. File modes still start from zero. Numeric clauses can be mixed with symbolic clauses: `-m +600,u+x` sets file mode `0700`, while `-m +600,-100` sets `0600`. Numeric assignments such as `=755` explicitly clear directory set-ID bits.

Numeric ownership changes use the filesystem's metadata support unless a `chown` hook is supplied; unsupported changes fail instead of reporting success. Owner and group names require `resolveUser` and `resolveGroup` hooks. Stripping requires a trusted `strip` hook, and security-context flags require an explicit `securityContext` profile (use `{ enabled: false }` for a host without SELinux). With an enabled security-context hook, `-Z` and `--context` apply to the destination and every newly created parent directory; existing parents keep their contexts. `--preserve-context` copies the source file context only. Path hooks receive strings for UTF-8 paths and SafeFS `BytePath` values for other Unix names. Exclusive rename needs filesystem support or a host hook. No native install/strip process is started automatically. `limits.maxFileBytes` and legacy `maxFileBytes` both apply; the smaller value wins and defaults to `Infinity`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
