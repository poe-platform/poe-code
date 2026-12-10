# pr

Run `pr` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { prCommands } from "@poe-platform/safe-bash/commands/pr";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(prCommands());
const result = await shell.exec("pr --help");
```

The module also exports `createPrCommand`, its command-list factory, and typed options and limits.

Use `-t` to omit headers, `-2` for two columns, `-m` to merge input files,
and `-l`/`-w` to set page length and width. Input and output stay in the virtual
filesystem and byte streams. Supported locales are `C`, `POSIX`, `C.UTF-8` and `C.utf8`;
header dates use UTC. Use `-D FORMAT` or `--date-format=FORMAT` to customize them.
The default single-column formatter emits bounded chunks
within long input lines and waits for the output sink. Column balancing and
custom layout padding still need their own memory budgets.

Set `limits` on `prCommands` to bound columns, page width, buffered bytes,
output bytes and work, for example `{ limits: { maxColumns: 64,
maxPageWidth: 4096, maxOutputBytes: 1048576 } }`. Limits default to unbounded;
explicit bounds are admitted before layout allocation. Supply `clock` for
reproducible stdin header dates. Duplicate registration fails unless
`replace: true` is supplied.
