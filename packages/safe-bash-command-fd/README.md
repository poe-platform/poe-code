# fd for Safe Bash

Find files and directories in your virtual filesystem with regular expressions,
globs, extensions, metadata filters, and directory ignore files. No host process
or implicit host filesystem is used.

```ts
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/core";
import { Shell, agentCommands } from '@poe-platform/safe-bash';

const fs = createMemoryFuseFileSystem();
await mkdirFusePath(fs, '/project/src', { recursive: true });
await writeFuseFile(fs, '/project/src/app.ts', new TextEncoder().encode('export {}'));
const shell = new Shell({ fs, cwd: '/project' }).use(agentCommands());
await shell.exec('fd -e ts'); // src/app.ts\n
await shell.dispose();
```

For explicit registration, import `fdCommands` or `createFdCommand` from
`@poe-platform/safe-bash/commands/fd`. This implementation workspace is private and bundled into Safe Bash.

| Task | Example |
| --- | --- |
| Smart-case regex, glob, or literal names | `fd 'test.*'`, `fd -g '*.ts'`, `fd -F 'a.b'` |
| Specify roots or prune matching directories | `fd --search-path src --search-path tests`, `fd --prune -t d` |
| Search from another virtual directory | `fd -C /project --strip-cwd-prefix` |
| Match full paths and multiple patterns | `fd -p src --and test` |
| Select extensions and types | `fd -e ts -e js -t f`, `fd -t d`, `fd -t l`, `fd -t x`, `fd -t e` |
| Exclude paths and bound depth | `fd -E vendor --min-depth 2 -d 4`, `fd --exact-depth 2` |
| Filter size and modification time | `fd -S +1ki --changed-within 1day --changed-before '2100-01-01'` |
| Include hidden or ignored entries | `fd -H`, `fd -I`, `fd -u`, `fd -uu` |
| Control ignore scope and follow links | `fd --no-ignore-vcs --no-ignore-parent -L` |
| Limit or test for matches | `fd -1`, `fd --max-results 10`, `fd -q pattern` |
| Print NUL records, absolute paths, or details | `fd -0`, `fd -a`, `fd -l` |
| Format paths | `fd --format '{//}/{/.}'` |
| Execute registered commands | `fd -e ts -x wc -l '{}' ';'`, `fd -e ts -X wc -l '{}' ';'` |

`-s` forces sensitive matching and `-i` forces insensitive matching. Smart case
considers all required patterns. `-p` matches the absolute path inside the virtual
filesystem. Output stays relative for relative search roots unless you add `-a`. Extensions are case insensitive and
include symlinks; a leading dot alone does not count as an extension. Types can be
repeated to combine types; `executable` includes executable files, while `empty`
restricts results to empty files or directories. Sizes use integer
bytes or decimal/binary units (`k`, `kb`, `ki`, `kib`, through tera). Times accept
durations, dates, or Unix seconds prefixed with `@`.

Hidden entries are skipped by default. `.gitignore`, `.ignore`, and `.fdignore`
are read entirely from the supplied VFS, including parent directories unless
`--no-ignore-parent` is set. `.fdignore` overrides `.ignore`, which overrides
`.gitignore`; nested rules override parent rules of the same kind. Negation
cannot reinclude descendants of a pruned directory. By default, `.gitignore` rules apply only inside the
virtual repository that contains them. A nested repository starts its own set of
Git rules. Use `--no-require-git` to apply them across repository boundaries and
outside repositories. Host Git configuration and global ignore files are never read.
`--ignore-file PATH` adds a VFS ignore file with patterns relative to the working
directory (including `-C`). Repeated files are applied in order, with later rules
taking precedence over earlier files and directory ignore files. Explicit files
remain active with `-I`; missing or unreadable explicit files fail the command.
`-I` disables automatic directory ignore files, `--no-ignore-vcs` disables only `.gitignore`, and
`-u` or `--unrestricted` disables automatic ignore files; two occurrences also
include hidden entries (`-uu`, `-u -u`, repeated `--unrestricted`, or mixed spellings).
This counted Safe Bash profile deliberately differs from native fdfind 9.0.0,
where a single `-u` already includes hidden entries. `--no-ignore` retains hidden filtering in both.
A later `--no-hidden` or `--ignore` resets the unrestricted count; an explicit
`-H` or `-I` can still enable its own behavior. Following links detects
ancestor cycles and retains dangling links as symlinks.

`--search-path` may be repeated and cannot be combined with positional roots.
`--prune` stops traversal into directories selected by all active filters.
`-c WHEN` aliases `--color WHEN` (`auto`, `always`, `never`); output remains plain text.

Output is deterministic, with `/` appended to directories. `-0` and execution
prefix ordinary relative paths with `./`. `--format` and execution substitute
`{}`, `{/}`, `{//}`, `{.}`, and `{/.}`; doubled braces escape literal braces.
Execution dispatches literal arguments through the Shell registry, sequentially;
batch execution permits one replacement token. Quote the terminating `';'` when
writing shell source. `-l` invokes the registered virtual `ls -ld` command.
With `-C`, listings and executed commands use the selected base directory.
`--max-results N` requires a positive integer; omitting it leaves results unlimited.
Normal empty searches succeed; quiet searches return 1 if no result exists.
Command failures and filesystem errors return a nonzero status. Entry-limit
exhaustion and broken output pipes stop the entire search, including later roots.
Root searches skip synthetic `/dev` when it is absent from the backing filesystem.

Traversal, ignore-file reads, and matching have no finite default resource
budgets. The SDK factory accepts explicit `maxEntries`, `maxIgnoreFileBytes`,
`maxRegexSteps`, and `maxRegexBufferBytes` ceilings; exhaustion is an error, never
silent truncation. Legacy `limits: {maxEntries, maxDepth}` and top-level `maxDepth`
remain available as explicit SDK resource ceilings, along with the `execute`
callback for standalone command dispatch. Regexes use Safe Bash's cooperative text engine; ignore/glob
matching uses its bounded glob engine. Supported regex syntax includes literals, classes,
anchors, groups, alternatives, repetitions, and shorthand classes. This is not
Rust regex syntax certification. Unsupported syntax fails explicitly.
