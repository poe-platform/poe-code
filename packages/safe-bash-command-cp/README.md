# Copy virtual files

Safe Bash provides `cp` for copying files and directory trees between configured virtual filesystems. Use `cp --parents a/b/file destination` to keep source directories beneath an existing destination directory. It supports recursive/archive copies, symbolic and hard links, metadata preservation, interactive overwrite, backups, update and no-clobber policies. Use `--update=none` to keep existing files, `--update=older` (or `-u`) to replace only older files, and `--update=all` to replace regardless of timestamps. Use `--no-preserve=LIST` to disable selected attributes after `-p`, `-a` or `--preserve`. Recursive copies report per-entry errors, continue copying remaining entries and exit with status 1 if any entry failed.

New files and directories respect the shell's umask. Use `-p`, `--preserve=mode` or `-a` to preserve source permissions instead. Overwriting an existing destination keeps its permissions unless mode preservation is requested.

```ts
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { cpCommands } from "@poe-platform/safe-bash/commands/cp";

const fs = createMemoryFuseFileSystem();
await writeFuseFile(fs, "/source", new TextEncoder().encode("hello"));
const shell = new Shell({ fs }).use(cpCommands({
  limits: { maxDirectoryEntries: 1000, maxRecursiveDirectoryDepth: 32 },
}));
await shell.exec("cp /source /copy");
await shell.dispose();
```

`cp` is also included in standard and agent commands. Use `replace: true` to replace an existing registration. Both directory limits default to `Infinity`, preserving standard-command behavior; finite limits reject excessive listings or recursion. Filesystem capabilities must support retained source reads and safe destination publication. Unsupported preservation capabilities fail explicitly.

This private workspace is bundled into Safe Bash. No separate installation is required. It uses only the configured virtual filesystem on Node, browser and workerd profiles.
