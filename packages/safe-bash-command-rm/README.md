# Safe Bash rm command

Removes files and directories in the supplied virtual filesystem, preserving raw
filename bytes through option parsing and traversal.

```ts
import { rmCommands } from "@poe-platform/safe-bash-command-rm";
shell.use(rmCommands({ limits: { maxDirectoryEntries: 10000, maxRecursiveDirectoryDepth: 64 } }));
```

Supports recursive, force, interactive, directory and verbose removal. Virtual
root protection remains enabled. Directory enumeration honors memory budgets,
cancellation and the configured entry/depth limits. No host shell is used.
