# printenv

Run `printenv` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { printenvCommands } from "@poe-platform/safe-bash/commands/printenv";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(printenvCommands());
const result = await shell.exec("printenv --help");
```

The module also exports `createPrintenvCommand`, its command-list factory, and typed options and limits.
