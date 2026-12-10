# base64

Run `base64` against your Safe Bash virtual filesystem, with streaming I/O and configurable resource limits. Enable only the commands your application needs.

```ts
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { base64Commands } from "@poe-platform/safe-bash/commands/base64";

const shell = new Shell({ fs: createMemoryFuseFileSystem() });
shell.use(base64Commands());
const result = await shell.exec("base64 --help");
```

The module also exports `createBase64Command`, its command-list factory, and typed options and limits.
