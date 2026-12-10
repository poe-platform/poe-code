# touch

Run `touch` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { touchCommands } from "@poe-platform/safe-bash/commands/touch";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(touchCommands());
const result = await shell.exec("touch --help");
```

The module also exports `createTouchCommand`, its command-list factory, and typed options and limits.
