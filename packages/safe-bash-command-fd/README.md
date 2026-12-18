# fd

Find the files worth opening before an agent starts reading a workspace. `fd` combines a concise name search with type and extension filters, so common tasks such as locating source files or documents do not need a full tree listing.

Its default hidden-file and ignore handling helps focus the search, with explicit switches when those entries are relevant too.

```mermaid
flowchart LR
    Input["A workspace and the kind of file needed"] --> Action["Search names, extensions, and types"]
    Action --> Result["A focused set of paths to inspect"]
```

| Task                | Use                    |
| ------------------- | ---------------------- |
| Find matching names | `fd report /work`      |
| Select files        | `fd -t f report /work` |
| Select an extension | `fd -e ts . /work`     |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { fdCommands } from "@poe-platform/safe-bash/commands/fd";

shell.use(fdCommands());
const result = await shell.exec("fd report /work");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Hidden files and applicable ignore rules are skipped by default. Rules in `.fdignore`, `.ignore`, `.gitignore`, and `.git/info/exclude` take precedence in that order over `--ignore-file` rules and the global fd ignore file. The global file is read from `$XDG_CONFIG_HOME/fd/ignore` or `$HOME/.config/fd/ignore` inside the virtual filesystem; `--no-global-ignore-file` disables it. `-H` includes hidden entries; `-I` disables automatic ignore files. Patterns can be Rust regular expressions, `-g` globs, or `-F` literals. Regular expressions support named captures and inline flags such as `(?x)`; lookarounds and backreferences are rejected. A dot matches newlines in filenames unless `(?-s)` disables that behavior.

`-x` invokes registered virtual commands concurrently for each result; `-j N` / `--threads N` controls concurrency (`-j 1` runs sequentially). The default uses the runtime’s reported hardware concurrency, or two when unavailable. `-X` invokes commands with all results, or sequential batches of at most `--batch-size N` results (zero means unlimited). Repeat either execution option to run commands in order for each result or batch, separating commands with an escaped `;`. A failed `-x` command skips later commands for that result; batch commands continue, and any command failure gives fd a nonzero status.

Output is plain by default because Safe Bash uses byte streams. `--color=always` applies fd’s default palette or `LS_COLORS`; `--color=auto` and `--color=never` stay plain. `--hyperlink=always` wraps displayed paths in terminal links to absolute virtual `file:///` URLs, with no host lookup. Bare `--hyperlink` (or `=auto`) follows the color setting; `=never` disables links. `--format` suppresses colors but retains requested links. Execution arguments stay undecorated. `--strip-cwd-prefix=never` retains `./`, `=always` (or the bare flag) removes it, and `=auto` retains it for `-0`, `-x`, `-X`, and detailed listings.

Output is plain by default because Safe Bash uses byte streams. `--color=always` applies fd’s default palette or `LS_COLORS`; `--color=auto` and `--color=never` stay plain. `--hyperlink=always` wraps displayed paths in terminal links to absolute virtual `file:///` URLs, with no host lookup. Bare `--hyperlink` (or `=auto`) follows the color setting; `=never` disables links. `--format` suppresses colors but retains requested links. Execution arguments stay undecorated. `--strip-cwd-prefix=never` retains `./`, `=always` (or the bare flag) removes it, and `=auto` retains it for `-0`, `-x`, `-X`, and detailed listings.

Unix filename bytes are preserved through traversal, matching, output, and child arguments, including names that are not valid UTF-8. Ordinary filesystem traversal errors are silent by default; `--show-errors` prints them without failing the search. Invalid search roots, unavailable required capabilities, and resource-limit failures remain errors.

Name and ordinary type searches use directory entries without fetching metadata for each file. Color output and size, age, executable and empty-file filters fetch the attributes they need; `-L` resolves symlink targets before filtering.

`--owner` / `-o` filters numeric user/group IDs or names, including `!` exclusions (for example, `-o !1000:100`). Names resolve through virtual `/etc/passwd` and `/etc/group`, each limited to 1 MiB. `-t` also accepts character devices, sockets and pipes; block-device filters are accepted but SafeFS does not expose block devices. `--one-file-system` (also `--mount` / `--xdev`) lists mount points without descending into a different filesystem; each explicit search root starts its own traversal. Missing required ownership or filesystem identity metadata reports an error.

`--literal`, `--dereference` and `--maxdepth` are aliases for `--fixed-strings`, `--follow` and `--max-depth`. `--regex`, `--no-follow`, `--relative-path` and `--ignore-vcs` override their opposite options. Modification-time filters also accept `--newer`, `--changed-after`, `--change-newer-than`, `--older` and `--change-older-than`.

Ignore files come from the virtual filesystem, not host Git configuration. `--max-results 0` leaves the result count unlimited; explicit traversal and resource limits still apply. Extension filters match suffixes, so `-H -e bashrc` includes `.bashrc`. Limits cover traversal, patterns, input/output, and work. An optional `context.memoryBudget` admits retained directory frontiers, ignore rules, batch paths, formatted output and child arguments before they grow, using conservative storage estimates. Reservations stay live through recursion and pending writes or child commands, and are released on success, rejection or cancellation. Omitted limits remain unlimited. Use explicit roots and depth limits for large trees.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
