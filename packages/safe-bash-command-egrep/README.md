# egrep

Run `egrep` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { egrepCommands } from "@poe-platform/safe-bash/commands/egrep";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(egrepCommands());
const result = await shell.exec("egrep --help");
```

The module also exports `createEgrepCommand`, its command-list factory, and typed options and limits.
