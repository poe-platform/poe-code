# sha1sum

Run `sha1sum` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { sha1sumCommands } from "@poe-platform/safe-bash/commands/sha1sum";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(sha1sumCommands());
const result = await shell.exec("sha1sum --help");
```

The module also exports `createSha1sumCommand`, its command-list factory, and typed options and limits.
