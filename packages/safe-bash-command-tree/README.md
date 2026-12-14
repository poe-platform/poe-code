# tree

Show the shape of a virtual filesystem at a glance. This Safe Bash command renders directory trees for agent workspaces, file browsers, and reports without launching a host `tree` process.

```mermaid
flowchart LR
    Files["Virtual files and directories"] --> Tree["tree"]
    Tree --> Display["Readable directory tree"]
    Tree --> JSON["JSON inventory"]
```

| Task                      | Command           |
| ------------------------- | ----------------- |
| Explore a directory       | `tree /work`      |
| Limit the displayed depth | `tree -L 2 /work` |
| Show directories only     | `tree -d /work`   |
| Include hidden entries    | `tree -a /work`   |
| Produce structured output | `tree -J /work`   |

## Add tree to your shell

Use the command export provided by `@poe-platform/safe-bash`:

```ts
import {
  createMemoryFuseFileSystem,
  mkdirFusePath,
  writeFuseFile
} from "@poe-platform/safe-fs/core";
import { Shell } from "@poe-platform/safe-bash";
import { treeCommands } from "@poe-platform/safe-bash/commands/tree";

const fs = createMemoryFuseFileSystem();
await mkdirFusePath(fs, "/work");
await writeFuseFile(fs, "/work/notes.txt", new TextEncoder().encode("Hello!"));

const shell = new Shell({ fs });
shell.use(treeCommands());
try {
  const result = await shell.exec("tree --charset=ASCII /work");
  console.log(result.stdout);
} finally {
  await shell.dispose();
}
```

```text
/work
`-- notes.txt

1 directory, 1 file
```

## Control traversal and output

Pass `limits` to `treeCommands()` to cap traversal depth, visited entries, entries per directory, path and metadata bytes, output bytes, arguments, and execution steps. Limits default to `Infinity`; set finite values when your application needs bounded work.

UTF-8 locales selected by `LC_ALL`, `LC_CTYPE`, or `LANG` use Unicode branches. `--charset` and `TREE_CHARSET` override locale selection. Spaces in filenames and symlink targets remain unchanged.

The module also exports `createTreeCommand`, `createTreeCommands`, `TreeCommandsOptions`, and `TreeLimits` for custom command registries. Registration rejects an existing `tree` command unless you explicitly pass `replace: true`.

See [Safe Bash](../safe-bash/README.md) for shell setup and filesystem choices.
