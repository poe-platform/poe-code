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
| Stay on the root filesystem | `tree -x /work` |
| Include hidden entries    | `tree -a /work`   |
| Produce structured output | `tree -J /work`   |
| Export XML | `tree -X /work` |
| Build a linked HTML inventory | `tree -H /files -T 'Workspace' -o /index.html /work` |
| Read a path list | `find /work -type f | tree --fromfile` |
| Read tab-indented names | `tree --fromtabfile /listing.txt` |
| Quote and classify names | `tree -QF /work` |
| Show matching source files | `tree --prune -P '*.ts' /work` |
| Match patterns without case | `tree --ignore-case -P '*.TXT' /work` |
| Include a matching directory's files | `tree --matchdirs --prune -P 'src/' /work` |
| Hide directory names | `tree -I 'cache/|build/' /work` |
| Respect virtual ignore files | `tree --gitignore /work` |
| Use an explicit ignore file | `tree --gitfile=/work/ignore /work` |
| Display file comments | `tree --info /work` |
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

Patterns support `*`, `**`, `?`, bracket ranges, `|` alternatives, and backslash literals. A trailing `/` matches directories only. As in tree 2.2.1, `-P` and `-I` match basenames, so `**/*.txt` matches no basenames; use `*.txt` to select text files at every depth. `--matchdirs` also matches directory paths relative to the listed root and includes the files immediately inside a matching directory. Use a pattern such as `src/**/` for matching deeper directories. `--prune` removes empty filtered directories, except matching directories selected by `--matchdirs`. With `-d`, pruning is disabled to retain the directory hierarchy, including empty directories.

`--gitignore` reads scoped `.gitignore` files and the virtual `$GIT_DIR/info/exclude`, when set. `--gitfile` adds an explicit ignore file. Ignore files support relative paths, globstars, directory rules, comments, and `!` exceptions; like tree 2.2.1, matching exceptions take precedence over exclusions. Ignored directories are not traversed. These options do not read host Git configuration.

`--info` reads scoped `.info` files; `--infofile` adds an explicit file. Put one or more patterns on separate lines, followed by tab-indented comment lines. Comments appear below text entries and in the JSON `info` field. Ignore files and comments share the traversal's metadata and work budgets.

`-X` emits XML and `-H baseHREF` emits HTML. `-T` sets the HTML title, `--nolinks` omits links, and `--hintro`/`--houtro` read custom HTML from virtual files. A leading `-` in the base URL removes the listed root from links. Names, titles, and link attributes are escaped for markup; path components are URL-encoded. `-o` writes to a virtual file. Combine `-R` and `-L` to generate `00Tree.html` pages at each depth boundary, sharing the invocation's traversal and output budgets.

`--fromfile` builds a tree from newline-separated paths, and `--fromtabfile` uses tab indentation to describe nesting. Operands select virtual input files; `.` reads standard input. `--fflinks` splits link targets at the first ` -> `. Listed paths need not exist and are never looked up. Invalid UTF-8, NULs, and skipped tab indentation levels produce errors. Path lists share the entry, depth, metadata, and work limits; recursive page generation applies to filesystem input.

`-C` forces color, with `TREE_COLORS` or `LS_COLORS` type and suffix colors. `-A` uses ANSI branch graphics; `-S` or `--charset=IBM437` emits CP437 branch bytes. `-q` replaces unprintable characters with `?`; `-N` preserves literal characters; `-Q` quotes names; `-F` appends directory and executable indicators. `--hyperlink` adds OSC 8 links to virtual absolute paths. `--scheme` and `--authority` customize their URLs; the default is `file://` with no host authority.

UTF-8 locales selected by `LC_ALL`, `LC_CTYPE`, or `LANG` use Unicode branches. `--charset` and `TREE_CHARSET` override locale selection. Spaces in filenames and symlink targets remain unchanged. Native filename and symlink bytes retain their identity during traversal, filtering, and sorting. Undecodable UTF-8 bytes appear as octal escapes in text, JSON, XML, and HTML; `-q` replaces them with `?`, while text `-N` preserves the original bytes. Links percent-encode the original path bytes.

`-x` lists mount points but does not descend onto a different virtual device, including followed directory links. Each operand establishes its own starting device. Filesystems without device metadata retain normal traversal; no host filesystem metadata is consulted.

Sort names using the virtual `LC_ALL`, `LC_COLLATE`, then `LANG` locale. C, POSIX, and unavailable locales use UTF-8 byte order; supported locales use the runtime's Unicode collation. `--charset` affects branches independently. Use `-v` for version order, `-t` or `--sort=mtime` for oldest modification first, `-c` or `--sort=ctime` for oldest status change first, and `--sort=size` for largest files first. With `--du`, size sorting uses the collected subtree totals. Equal metadata values use name order; unavailable metadata sorts as zero. `-r` reverses the chosen order. `--dirsfirst` and `--filesfirst` group entries independently of reversal; the last grouping option wins. `-U` or `--sort=none` preserves filesystem order and disables grouping and reversal.

The module also exports `createTreeCommand`, `createTreeCommands`, `TreeCommandsOptions`, and `TreeLimits` for custom command registries. Registration rejects an existing `tree` command unless you explicitly pass `replace: true`.

See [Safe Bash](../safe-bash/README.md) for shell setup and filesystem choices.
