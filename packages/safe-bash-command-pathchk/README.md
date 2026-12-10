# safe-bash-command-pathchk

Validate file path validity and POSIX portability across systems.

Resource limits default to `Infinity`; configure finite quotas through command options when needed.

Existing path components must be directories before `/..` traversal or a trailing slash. Check paths for non-portable characters, leading hyphens, empty names, component length limits (`NAME_MAX`), and path length limits (`PATH_MAX`).

## Features

- `-p` — Check against the POSIX portable filename character set and 14-byte / 256-byte limits
- `-P` — Reject empty path arguments and path components starting with `-`
- `--portability` — Combine `-p` and `-P` checks in a single flag

## Quick Start

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from "@poe-platform/safe-bash";

const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
const res = await shell.exec("pathchk --portability src/index.ts");
```

Resource limits are disabled (`Infinity`) by default. Pass `limits` to the command factory or plugin to enforce bounds; omitted limits remain disabled.
