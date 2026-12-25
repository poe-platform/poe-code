# grep

Bring the relevant lines into an agent's context instead of sending it an entire log or source file. `grep` selects matching text and can include nearby context, making it easier to investigate an error or locate where an identifier is used.

Literal, regex, and recursive searches cover different ways of narrowing the workspace before deeper inspection.

Filename operands and recursive listings preserve raw filesystem bytes in matching-line prefixes and filename output, including NUL-delimited `-lZ` output.

```mermaid
flowchart LR
    Input["Logs or source files too large to read in full"] --> Action["Select matches and useful nearby context"]
    Action --> Result["An excerpt for the next investigation step"]
```

| Task                  | Use                           |
| --------------------- | ----------------------------- |
| Show line numbers     | `grep -n error /log.txt`      |
| Use a literal pattern | `grep -F 'a.b[0]' /input.txt` |
| Include nearby lines  | `grep -C 2 error /log.txt`    |

Explicit `-A0`, `-B0`, and `-C0` separate nonadjacent matching groups with `--`, including with `-o`. Use `--group-separator=SEP` to change the separator or `--no-group-separator` to suppress it.

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { grepCommands } from "@poe-platform/safe-bash/commands/grep";

shell.use(grepCommands());
const result = await shell.exec("grep -n alpha", {
  stdin: "alpha\nbeta\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Default searches report matching binary input on stderr and return success; `-I` skips binary input, while `-a` searches it as text and preserves the original output bytes. Binary detection checks each input buffer before matching; as with GNU grep, text already emitted from earlier reads is retained when binary data arrives later. Binary matches also honor `-c` counts, `-l` filenames, and `-q` status-only searches. C.UTF-8 searches support Unicode case folding, word boundaries, bracket members, and POSIX character classes while retaining byte offsets. Locale selection follows `LC_ALL`, `LC_CTYPE`, then `LANG`, defaulting to C.UTF-8; `C` and `POSIX` retain ASCII case and word rules. `-P` supports numeric backreferences, lookahead, fixed-length lookbehind alternatives, atomic groups, possessive quantifiers, capture/assertion conditionals, and numbered or named subroutine calls (including recursion and `DEFINE` groups). Each lookbehind alternative must have a fixed length; unbounded lookbehind remains unsupported. Compilation, backtracking, and recursion have bounded budgets.

Use `--color=always` for GNU-style match highlighting, customized with `GREP_COLORS` (`mt`, `ms`, `mc`, `sl`, `cx`, `fn`, `ln`, `bn`, `se`, `rv`, and `ne`); `auto` and `never` keep non-terminal output plain. `-T` aligns numeric prefixes and inserts a tab before the text. `-U` (or `--binary`) preserves raw bytes without text-mode translation.

Use `-F` for literal matching, `-E` for extended patterns, and `-r` for recursion. Recursive searches preserve discovered filename bytes, including non-UTF-8 names on byte-capable filesystems, in prefixes and NUL-delimited output (`-Z`). Basic and extended patterns support numbered backreferences, collating symbols such as `[[.a.]]`, and equivalence classes such as `[[=a=]]`. Regex and stream limits are configurable. Built-in regex provider budgets also apply to VM patterns such as `-P` lookahead, and cancellation stops the same scan. Custom providers without VM budget accounting reject these patterns. Aliases are available as separate [egrep](../safe-bash-command-egrep/README.md) and [fgrep](../safe-bash-command-fgrep/README.md) plugins. When `POSIXLY_CORRECT` is set (even to an empty value), options must precede the first operand; later arguments such as `-n` and `-2` are filenames. Otherwise options may follow operands.

Use `grep --indexed -r -F -n 'literal text' directory` when the filesystem provides indexed candidates. This requests at most 100 candidates below one explicit directory, then reads them with the normal matcher and output formatting. `-F` permits literal punctuation; a plain pattern without regex operators also works. Case selection (`-i`), context, and filenames (`-l`) remain available. Candidate names must be UTF-8, and symlinks are never followed.

An index can omit new, unindexed, or truncated results. Incomplete searches print a diagnostic and exit 2, including with `-q` or `-s`; a missing match does not prove absence. Stale candidates also make the search incomplete while preserving other verified matches. Unsupported providers and options fail without a directory traversal fallback. Indexed mode rejects pattern files, multiple patterns or directories, inversion, `-L`, `-c`, file filters, Perl matching, and NUL-delimited records. Without `--indexed`, ordinary exact search is unchanged.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
