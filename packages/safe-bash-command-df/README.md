# safe-bash-command-df

GNU-compatible disk and inode usage reporting for virtual filesystems.

Resource limits default to `Infinity`; configure finite quotas through command options when needed. `maxVisitedEntries` bounds the total entries counted across default mounts; exceeding it reports an error and exits with status 1 instead of printing partial usage. Files under `/tmp` contribute to the tmpfs mount, independently of root usage.

Inspect filesystem capacity, used space, available blocks, and inode counts across mounted virtual filesystems with human-readable and custom column formatting.

## Features

- `-h` / `--human-readable` and `-H` / `--si` — Format sizes in binary (1024) or SI (1000) units
- `-i` / `--inodes` — Report inode allocation and free inode percentages
- `-T` / `--print-type`, `-t TYPE`, `-x TYPE` — Display or filter mounts by filesystem type
- `-P` / `--portability`, `--total`, `--output=FIELD_LIST` — POSIX single-line layout, grand totals, and custom field selection

## Quick Start

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
const res = await shell.exec("df -h -T --total /");
```

Resource limits are disabled (`Infinity`) by default. Pass `limits` to the command factory or plugin to enforce bounds; omitted limits remain disabled.
