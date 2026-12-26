# mv

Portable `mv` command for Safe Bash. Preserves filename bytes for source operands,
destination operands, directory targets and backups. Moves run entirely in the
supplied filesystem, including guarded copy-and-remove moves across devices.

```ts
import { mvCommands } from "@poe-platform/safe-bash-command-mv";

shell.use(mvCommands({ limits: { maxDirectoryEntries: 10_000, maxRecursiveDirectoryDepth: 64 } }));
```

`createMvCommand` returns one command definition; `createMvCommands` returns its
command list. The plugin rejects an existing `mv` unless `replace: true` is set.
Directory limits apply to backup scans and cross-device traversal. Streamed copies
also respect the command context's input budget and cancellation signal.
