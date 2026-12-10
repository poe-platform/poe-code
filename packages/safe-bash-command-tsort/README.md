# tsort

Run `tsort` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs. Accepts GNU coreutils 9.10’s `-w` compatibility option as a no-op, including repeated `-ww`.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { tsortCommands } from "@poe-platform/safe-bash/commands/tsort";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(tsortCommands());
const result = await shell.exec("tsort --help");
```

The module also exports `createTsortCommand`, its command-list factory, and typed options and limits.
