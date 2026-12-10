# realpath

Run `realpath` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { realpathCommands } from "@poe-platform/safe-bash/commands/realpath";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(realpathCommands());
const result = await shell.exec("realpath --help");
```

The module also exports `createRealpathCommand`, its command-list factory, and typed options and limits.
