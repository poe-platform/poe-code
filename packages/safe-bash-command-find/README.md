# find

Select the files a workflow should act on without opening every directory by hand. `find` combines path, name, type, and other supported predicates to build a file list or invoke a registered virtual command on matching entries.

Use it to locate source files for analysis, inspect a subset of a workspace, or apply the same operation across a directory tree.

```mermaid
flowchart LR
    Input["A directory tree and selection criteria"] --> Action["Traverse entries and test predicates"]
    Action --> Result["Matching paths or per-file operations"]
```

| Task                  | Use                       |
| --------------------- | ------------------------- |
| List a tree           | `find /work`              |
| Find TypeScript files | `find /work -name '*.ts'` |
| Select regular files  | `find /work -type f`      |
| Stay on one filesystem | `find /work -xdev` |
| Match link targets    | `find /work -lname '../assets/*'` |
| Find recent changes   | `find /work -mtime -0.5` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { findCommands } from "@poe-platform/safe-bash/commands/find";

shell.use(findCommands());
const result = await shell.exec("find /work");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

`find --help` (also `-help`) prints supported usage; `find --version` (also `-version`) identifies the safe-bash virtual implementation. Both exit without reading stdin, accessing files, or running actions. These flags are recognized as expression primaries, so `-name --help` and `-exec child --help \;` keep their ordinary operand meanings.

`find -D help` lists the supported virtual diagnostic modes and exits without filesystem access. `find -D tree /work -name '*.ts'` prints the expression tree to stderr in evaluation order, then runs the search. There is no optimizer; unsupported diagnostic modes fail. `find -D rates /work -name '*.ts'` reports successes and failures for each explicit predicate or action after traversal. Skipped predicates retain zero counts; repeated occurrences have separate rows. Combine diagnostics with commas, for example `-D tree,rates`.

`-O0` is accepted before starting paths (for example, `find -O0 /work -print`); expressions retain left-to-right lazy evaluation and action order.

`-fprint FILE` writes matching paths with newlines, `-fprint0 FILE` uses NUL separators, and `-fprintf FILE FORMAT` writes the same formats as `-printf`. Targets are virtual files, created or truncated during setup even when no paths match. Actions sharing a file write in expression order; none adds an implicit stdout print. Output streams in bounded chunks under the shell's output and filesystem limits, and descriptors close on completion or failure.

`-follow` follows root and nested symbolic links like `-L`, including type and link-name tests anywhere in the expression. Reference tests (`-newer`, `-anewer`, `-cnewer`, `-newerXY`, and `-samefile`) retain the policy at their position: references before `-follow` use link metadata under the default `-P`, and references after it use target metadata. Leading `-L` or `-H` follows references throughout. Dangling links retain their own metadata, and traversal detects directory cycles.

`-xdev` (also `-mount`) visits directories on other filesystems but does not descend into them. Each starting path sets its own device boundary, using the target metadata when links are followed. Device numbers are qualified by their filesystem identity domain; unavailable directory identity reports an error and prevents descent.

`-fstype TYPE` selects the exact filesystem type exposed by each entry's metadata; `-printf '%F'` prints it. For example, `find /work -fstype remote-store -prune -o -print` skips directories of that type. Missing filesystem type metadata produces a diagnostic when evaluated. These operations use virtual metadata without consulting host mounts or opening file contents.

`-noleaf` is accepted and always true. Traversal already visits children without relying on Unix directory link counts, so this option requires no extra filesystem work.

`-warn` enables advisory warnings from that point in the expression; `-nowarn` disables them. Warnings identify slash-containing `-name`/`-iname` patterns and global traversal options placed after tests or actions. They default to enabled only when virtual stdin is a terminal and `POSIXLY_CORRECT` is unset. Both controls are always true and preserve implicit printing; format warnings and errors remain visible with `-nowarn`.

`-ls` lists inode, allocated blocks, symbolic permissions, link count, owner, group, size, modification time and escaped path; symbolic links include their stored target. `-fls FILE` writes the same rows to a virtual file, creating or truncating it even when nothing matches. Blocks are 1024 bytes, or 512 when `POSIXLY_CORRECT` is set. Dates use the virtual `TZ` (UTC by default) and English month names. Owners use virtual `/etc/passwd` and `/etc/group` names, with numeric fallback and `root` for ID zero when no virtual mapping exists. Listing never opens the listed file contents; unavailable required metadata produces a diagnostic.

`-printf` selects timestamps with `%A` (access), `%C` (metadata change), `%T` (modification), or `%B` (birth), followed by a time selector. For example, `find /work -printf '%T@ %p\n'` prints seconds since the epoch with nanoseconds; `%T+` prints a calendar timestamp in the virtual `TZ` (UTC by default). Unknown birth time produces an empty field.

Name/type-only searches use directory listings for regular-file leaves without fetching their metadata. Size, timestamp, permission, and mutation operations retain real metadata checks.

`find -D stat /work -print` traces virtual traversal and predicate metadata requests to stderr, including followed links, retained lookups, batched children and metadata scans. These describe virtual filesystem operations, not host syscalls; name-only leaves do not acquire extra metadata. Combine modes with commas, for example `-D tree,stat`. Diagnostics stream with backpressure and preserve normal stdout.

`-printf '%-10.3p'` prints at most three path bytes, then pads to ten columns; `%10.3p` pads on the left. String precision counts bytes and preserves raw filenames. Width and precision are limited to 2147483647; padding streams through bounded buffers and honors work, memory, and cancellation budgets.

`-printf "%m %M %p\n"` prints octal permissions, symbolic permissions, and the path. `%#m` adds a leading zero to nonzero octal modes. Symbolic modes include the file type and set-ID/sticky bits. A filesystem without mode metadata prints zero permissions; followed links use the target’s mode.

`-mtime`, `-atime`, and `-ctime` accept fractional days; `-mmin`, `-amin`, and `-cmin` accept fractional minutes. For example, `-mtime -0.5` selects changes within the last half day. Decimal comparisons retain nanosecond boundaries, and malformed or out-of-range operands fail before actions run.

`-ignore_readdir_race` suppresses missing-entry errors while obtaining traversal metadata or deleting entries, including missing starting points. A vanished entry makes `-delete` succeed, so subsequent actions still run. Other errors remain failures. `-noignore_readdir_race` restores the default reporting; the last option applies to the whole search.

`-nouser` and `-nogroup` select entries whose UID or GID has no record in virtual `/etc/passwd` or `/etc/group`. Missing account files mean empty databases; unreadable files fail before actions run. Missing ownership metadata produces a diagnostic. Each database is read once per invocation, without host account lookup.

`-user NAME` and `-group NAME` select owners from virtual `/etc/passwd` and `/etc/group`. A matching account name takes precedence over a numeric ID; otherwise a nonnegative numeric operand matches the ID directly. Each database is read once per invocation, with a 1 MiB limit plus caller input, memory, work and cancellation budgets. Missing databases are empty; unreadable databases and unknown names fail before actions run. Host accounts are never consulted.

`-uid n` and `-gid n` select numeric owners and groups from filesystem metadata without opening file contents. Use `+n` for IDs greater than `n` and `-n` for IDs less than `n`. Missing owner or group metadata produces a diagnostic; malformed operands fail before any actions run. `-printf '%U %G\n'` prints numeric user and group IDs, including zero; unavailable IDs produce a diagnostic. Width and precision format these IDs as strings. `%u` and `%g` print names from the virtual `/etc/passwd` and `/etc/group`, falling back to decimal IDs when unknown. Account files are read once per invocation when needed; host accounts and environment usernames are never consulted.

Predicates include name/type selection, link-target globs (`-lname` and case-insensitive `-ilname`), access checks, and supported timestamp comparisons. `-xtype` tests symlinks with the opposite follow policy from `-type`: targets under `-P`, links under `-L`, and links only at command-line roots under `-H`. Dangling links match `-xtype l`. `-printf "%l %Y\n"` prints the stored link target and target type; `%l` is empty for ordinary files and followed links. `%Y` reports `N` for missing targets, `L` for loops, and `?` with a diagnostic for other lookup failures. `-lname` matches the stored target text. Resolved links followed by `-L` (or starting links followed by `-H`) do not match; dangling links still do. Date expressions use the virtual `TZ`, defaulting to UTC. `-daystart` changes the origin for subsequent `-atime`, `-ctime`, `-mtime`, `-amin`, `-cmin`, and `-mmin` tests; earlier tests keep the invocation-time origin. For example, `find /work -daystart -mtime 1` selects the preceding day’s interval. Like GNU find, intervals remain fixed at 24 hours and day start uses the current virtual timezone offset, including on daylight-saving transition days. `-exec` and `-execdir` invoke registered virtual commands through the context; they never start host processes. Traversal, print actions, and command arguments preserve native filename bytes, including names that are not UTF-8. `-execdir` requires a UTF-8 working directory because virtual command contexts use string working directories.

`-printf '%b %k %S\n'` prints allocated 512-byte blocks, allocated 1024-byte blocks, and allocated bytes divided by logical size. Block counts round upward and retain integer precision; they never substitute logical size for unavailable allocation. `%S` uses general floating-point formatting (six significant digits by default) with numeric width, precision and flags. Zero-size sparseness is unspecified by GNU find; this implementation prints `1` for zero allocation and `inf` otherwise. Missing allocation produces a diagnostic.

`-printf "%i %D %n\n"` prints the display inode number, device number, and hard-link count. Values retain full integer precision and support string field width and precision. Missing display metadata reports an error; filesystem identity domains do not alter displayed numbers.

`-inum n` selects the filesystem’s display inode number; `+n` selects numbers above it and `-n` below it. Comparisons preserve full integer precision. Filesystems without display inode metadata report an error. `-samefile path` selects hard links to the reference by matching its identity domain, device, and inode. Missing reference files or identity metadata produce a diagnostic before actions run. `-L` and `-H` follow reference symlinks; `-P` compares the link itself.

`-used n` compares access time minus change time without consulting the current clock. Whole-day operands use GNU boundaries: `n` selects ages from `n - 1` days inclusive to `n` days exclusive; `+n` selects ages greater than `n` days and `-n` selects ages less than `n` days. Access times before change times never match. Both timestamps are required; missing metadata produces a diagnostic.

`-ok COMMAND … \;` and `-okdir COMMAND … \;` prompt on stderr before each virtual command. Responses beginning with `y` or `Y` accept; other responses and empty EOF reject and make the action false. The child receives empty stdin; `-okdir` runs in the matching file’s directory with `./name` arguments. Confirmation streams one line at a time under input, memory, work and cancellation budgets. These actions cannot use `+` batching or share stdin with `-files0-from -`.

Batched commands are attempted once, including when a command throws after side effects. A failed flush marks the search as failed and interrupts the entry that triggered it; traversal continues with later entries without retrying the failed batch. Cancellation stops traversal.

`-files0-from FILE` streams NUL-separated starting paths from a virtual file; `-files0-from -` reads stdin. Empty input visits nothing. Paths can contain newlines or non-UTF-8 bytes, and the last path need not end in NUL. Explicit starting paths cannot be combined with this option. Empty records report an error; later paths are still visited. Input and memory budgets apply while reading, and readers close on completion, cancellation, errors, or `-quit`.

`-quit` immediately stops expression evaluation and traversal. Actions after it do not run; queued `-exec … +` and `-execdir … +` batches still finish before exit.

The regex predicates match the whole displayed path. The default is GNU find’s Emacs syntax (`findutils-default`), with escaped groups and alternation and a dot that also matches newline. `-regextype` selects the syntax for following `-regex` and `-iregex` predicates: `emacs`, `posix-basic`, `posix-extended`, `posix-minimal-basic`, `awk`, `gnu-awk`, `posix-awk`, `grep`, `egrep`, `posix-egrep`, `ed`, or `sed`. For example, `find /work -regextype posix-extended -regex '.*/[[:digit:]]+'` selects numeric filenames. Unsupported names and syntax fail before actions run. Compilation and matching check the caller’s work, memory, and cancellation budgets; a budget failure stops traversal and pending actions. `limits.maxDirectoryEntries` bounds directory admission and is unbounded when omitted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
