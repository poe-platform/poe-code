# tree

Help an agent find its way around a workspace before it starts opening files. `tree` turns virtual directories into a compact map, so a prompt can show where source, tests, and documents live without including their contents.

Use `-L` to keep a large workspace overview short, `-d` to focus on its organization, or `-J` to give your application a structured inventory. The command reads the same virtual filesystem as the rest of your Safe Bash session; you do not need to copy those files onto the host to run a native utility.

```mermaid
flowchart LR
    Files["Agent's virtual workspace"] --> Tree["tree: choose depth and entries"]
    Tree --> Display["A compact map for the next prompt"]
    Tree --> JSON["A JSON inventory for your application"]
```

| Task                      | Command           |
| ------------------------- | ----------------- |
| Explore a directory       | `tree /work`      |
| Limit the displayed depth | `tree -L 2 /work` |
| Show directories only     | `tree -d /work`   |
| Include hidden entries    | `tree -a /work`   |
| Produce structured output | `tree -J /work`   |
| Inspect permissions and owners | `tree -pug /work` |
| Show sizes and directory totals | `tree -h --du /work` |
| Inventory timestamps and identities | `tree -Js --timefmt='%F %T' --inodes --device /work` |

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

Metadata comes from the virtual filesystem: `-p` shows permissions, `-u`/`-g` show owner IDs (`root` for zero), `-s` shows bytes, and `-h`/`--si` scale by 1024/1000. `--du` sums selected descendants plus each directory's own size, respecting `-L`, filters, and traversal limits. `--metafirst` places metadata before branches. No host account database is consulted.

`-D` shows modification times; `--timefmt` accepts strftime formats and enables timestamps. Dates use the virtual `TZ` (UTC by default) and `LC_ALL`/`LC_TIME`/`LANG` locale. Missing metadata appears as `?` in text and `null` in JSON. JSON byte sizes and identity fields retain exact integer digits; use a lossless JSON reader for values above JavaScript's safe integer range. Human sizes are strings; the `--du` report always contains an exact byte total.

UTF-8 locales selected by `LC_ALL`, `LC_CTYPE`, or `LANG` use Unicode branches. `--charset` and `TREE_CHARSET` override locale selection. Spaces in filenames and symlink targets remain unchanged.

Sort names using the virtual `LC_ALL`, `LC_COLLATE`, then `LANG` locale. C, POSIX, and unavailable locales use UTF-8 byte order; supported locales use the runtime's Unicode collation. `--charset` affects branches independently. Use `-v` for version order, `-t` or `--sort=mtime` for oldest modification first, `-c` or `--sort=ctime` for oldest status change first, and `--sort=size` for largest files first. Equal metadata values use name order; unavailable metadata sorts as zero. `-r` reverses the chosen order. `--dirsfirst` and `--filesfirst` group entries independently of reversal; the last grouping option wins. `-U` or `--sort=none` preserves filesystem order and disables grouping and reversal.

The module also exports `createTreeCommand`, `createTreeCommands`, `TreeCommandsOptions`, and `TreeLimits` for custom command registries. Registration rejects an existing `tree` command unless you explicitly pass `replace: true`.

See [Safe Bash](../safe-bash/README.md) for shell setup and filesystem choices.
