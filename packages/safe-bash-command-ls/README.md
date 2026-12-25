# ls

Help an agent choose what to open next in its virtual workspace. `ls` shows the files available and, when requested, their sizes, permissions, timestamps, and link targets, so a directory can be assessed before reading its contents.

Use a short listing for navigation or a detailed listing when investigating an unexpected file or output artifact.

```mermaid
flowchart LR
    Input["A directory the agent needs to explore"] --> Action["List names and selected file metadata"]
    Action --> Result["Enough context to choose the next file"]
```

| Task                 | Use           |
| -------------------- | ------------- |
| List a directory     | `ls /work`    |
| Include hidden files | `ls -a /work` |
| Show metadata        | `ls -l /work` |
| Omit matching names  | `ls --ignore='*.tmp' /work` |
| Follow operand links | `ls -H /work-link` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { lsCommands } from "@poe-platform/safe-bash/commands/ls";

shell.use(lsCommands());
const result = await shell.exec("ls /work");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Long options accept unambiguous prefixes, such as `--wid=40`, `--form=commas`, and `--sor=size`. `--numeric-uid-gid` selects the numeric long listing (`-n`); `--no-group` omits its group column (`-G`). Colors remain plain text, including with `--col=always`.

`-F` or `--classify[=always]` marks executable files with `*`, directories with `/`, and symlinks with `@`. `--classify=none` and `--classify=auto` leave the current indicator style unchanged for the nonterminal output sink; use `--indicator-style=none` to clear earlier indicators. GNU mode aliases and unambiguous abbreviations are accepted.

`--zero` terminates records with NUL and selects one entry per record (or preserves long format). It resets quoting and control hiding; later quoting options still apply. Names, recursive paths, and symlink targets preserve non-UTF-8 bytes. `-b` escapes invalid bytes, and `-q`/`--hide-control-chars` replaces unprintable characters with `?` after quoting. `--show-control-chars` clears hiding without changing the quoting style.

Columns and comma layouts measure Unicode display cells in UTF-8 locales, including wide and combining characters. `-T`/`--tabsize` sets tab stops (default 8); `-T0` uses spaces for padding. Literal tabs are measured at their actual column.

`-D`/`--dired` adds byte offsets for names and recursive directory headers in long listings; it cannot be combined with `--zero` in long format. `--hyperlink[=always|auto|never]` wraps names in OSC 8 links to absolute paths within the supplied filesystem, without a host-machine name. `auto` emits links only when the caller reports a terminal. Active hyperlinks disable dired offsets.

Long listings align link counts, identities, sizes, and device numbers across each directory or group of file operands. Owner/group names come only from `/etc/passwd` and `/etc/group` in the supplied filesystem; unavailable names remain numeric. `-n`/`--numeric-uid-gid` skips account lookups.

`-s`/`--size` shows allocated blocks; `-k` selects 1024-byte allocation units. `--block-size=SIZE` scales both allocation and long-listing sizes (for example `512`, `1K`, or `MB`); `-h` uses powers of 1024 and `--si` uses powers of 1000. Allocation comes from filesystem metadata: unavailable allocation and directory totals display `?`. `-Z`/`--context` displays `?` because the filesystem contract does not provide security labels.

`--author` adds the owner identity after the group in long listings, including `-n`; it remains visible with `-g` or `-o` and has no effect on other listing formats.

Invalid or ambiguous `--sort` values return status 1. A missing required option argument or an unknown option returns status 2.

`--sort=width` lists the shortest printed filenames first, breaking ties by name. Quoting affects the measured width; `-r` reverses the order and `-C` retains columns. C/POSIX counts non-ASCII bytes individually; UTF-8 uses portable Unicode display cells.

Name and extension sorting, including ties for size, time, and width, resolves `LC_ALL`, then `LC_COLLATE`, then `LANG` (ignoring empty settings, defaulting to `C`). `C`, `POSIX`, and C UTF-8 spellings use UTF-8 byte order. Other locales use the runtime's Unicode collation data through `Intl.Collator`; POSIX names such as `de_DE.UTF-8` are accepted. This portable collation can differ from a host libc's locale tables. Unavailable locales and locale modifiers fail with status 2 before listing; use `LC_ALL=C` for reproducible byte ordering. `-U` bypasses collation. `-v` / `--sort=version` follows GNU file-version ordering independently of locale: dot entries first, tilde before the end of a name, exact numeric runs, archive suffixes after their stem, and byte ordering for ties.

`--time=mtime` (or `--time=modification`) sorts newest first unless long format or an explicit sort is selected. `-l` keeps name order; `--sort=name`, `--sort=size`, and `--sort=none` take precedence over implicit time sorting. `--time=birth` / `--time=creation` selects the filesystem’s creation timestamp; unavailable birth times display `?` and tie by name when sorting.

`TIME_STYLE`, `QUOTING_STYLE`, and positive `COLUMNS` values provide defaults for timestamp formats, filename quoting, and column width; command-line options override them. Invalid quoting defaults warn and use literal names; invalid column defaults use 80 columns. Dates resolve `LC_ALL`, then `LC_TIME`, then `LANG`, using the calendar engine’s bundled locale data. `posix-` time styles retain the default format under `C` or `POSIX` and apply the selected style in other locales.

Paths resolve within the supplied filesystem. Sorting, long listings, colors, and layout follow the supported virtual ls options; available metadata depends on the filesystem adapter. If a child’s metadata cannot be read, its name remains in the listing with `?` for unavailable fields. Readable entries and recursive sibling directories are still listed, with diagnostics. Unreadable child entries return status 1; failures to list command-line directories and recursive ancestor loops return status 2. Use output and traversal limits when listing large directories. A supplied `memoryBudget` admits operand storage, directory working copies, quoted names, and layout/output buffers before allocation, and releases them on completion, errors, or cancellation. Recursive listings keep ancestor storage charged until traversal returns; budgeted traversal reads one directory at a time. `limits.maxOutputBytes` bounds the total UTF-8 listing per execution, including names, metadata, separators, and recursive directory headers. A write that would exceed it is rejected with a nonzero exit status; earlier output is retained. The default is unlimited. The plugin can be installed individually when a larger command preset is unnecessary.

`-I`/`--ignore` and `--hide` omit directory entries matching shell patterns, including during recursive listings. Repeat them to exclude multiple patterns. Explicit path operands are always listed. `-a` and `-A` disable `--hide`, but keep `--ignore`; matching a leading dot requires a literal dot in the pattern. `-H`/`--dereference-command-line` follows operand symlinks, while `--dereference-command-line-symlink-to-dir` follows only operand links to directories. `-L` also follows links within listings. The last dereference option wins.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
