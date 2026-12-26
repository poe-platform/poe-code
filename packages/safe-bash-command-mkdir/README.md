# mkdir

Portable `mkdir` for Safe Bash, preserving filename bytes in the supplied
filesystem. Supports `-p`/`--parents`, `-m`/`--mode`, `-v`/`--verbose`, and `--`.

```ts
import { mkdirCommands } from "@poe-platform/safe-bash-command-mkdir";

shell.use(mkdirCommands({ limits: { maxArgumentBytes: 1024 * 1024 } }));
```

`createMkdirCommand` returns one command definition; `createMkdirCommands` returns
its command list. Set `replace: true` to replace a registered command. Argument
limits count original bytes before any directory is created. Commands honor the
context's cancellation signal and filesystem creation mask. Explicit modes apply
to the requested directory; existing directories retain their modes with `-p`.
