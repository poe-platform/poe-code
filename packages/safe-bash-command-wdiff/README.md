# wdiff

Review the wording that changed between two drafts. `wdiff` highlights word-level differences, making a small edit easier to find when a whole paragraph occupies one long line.

Use it for prose, generated reports, or other text where a line-level replacement hides the size of the actual change.

```mermaid
flowchart LR
    Need["Two drafts of the same text"] --> Action["wdiff: compare their words"]
    Action --> Result["Focused changes for editorial review"]
```

| Task                      | Command                 |
| ------------------------- | ----------------------- |
| Compare documents         | `wdiff old.txt new.txt` |
| Compare stdin with a file | `wdiff - revised.txt`   |
| Count changed words | `wdiff -s old.txt new.txt` |
| Show only statistics | `wdiff -s123 old.txt new.txt` |
| Ignore letter case        | `wdiff -i old.txt new.txt` |
| Review a unified diff | `wdiff -d changes.diff` or `diff -u old.txt new.txt \| wdiff -d` |
| Hide deleted words | `wdiff -1 old.txt new.txt` |
| Show only changes | `wdiff -3 old.txt new.txt` |
| Customize inserted text | `wdiff -y "<ins>" -z "</ins>" old.txt new.txt` |
| Keep markers on each line | `wdiff -n old.txt new.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { wdiffCommands } from "@poe-platform/safe-bash/commands/wdiff";

shell.use(wdiffCommands());
const result = await shell.exec("wdiff old.txt new.txt");
console.log(result.stdout);
```

## Behavior and limits

`-h` / `--help`, `-v` / `--version`, and `-C` / `--copyright` print information and exit successfully without reading inputs. Version and copyright output identify the Safe Bash implementation and its MIT license. Long options accept unambiguous abbreviations, such as `--stat` for `--statistics`. Unknown options and ambiguous prefixes return status 2; use `--` before filenames beginning with `-`.

`-d` / `--diff-input` reads one unified diff file, or stdin when omitted or `-`. Leading `-` and `+` route lines to the old and new text; a leading space is removed from common lines. File headers are compared too, while hunk headers remain visible. The comparison uses the same formatting and resource limits as two-file mode.

`-s` / `--statistics` appends each input’s total words, common words, isolated deletions or insertions, and changed words with whole-number percentages. Replacements count as changed words on each side; `-s123` shows only statistics. Counts follow the comparison, including `-i`, and preserve its exit status.

Removed words appear as `[-old-]` and added words as `{+new+}`. Whitespace alone is not a difference. `-i` / `--ignore-case` ignores ASCII letter case while preserving original spelling and bytes in the output; non-ASCII bytes remain distinct. Status is 0 for equal words and 1 for differences. Comparison storage is reserved against the host memory budget and released on completion, failure, or cancellation. The cell limit applies independently of the compact storage size. Defaults permit 8 MiB cumulative input and 4,000,000 comparison cells; output selection (`-1`/`-2`/`-3`), custom markers (`-w`/`-x`/`-y`/`-z`), line wrapping (`-n`), printer overstrikes (`-p`), and less overstrikes (`-l`) support their GNU long names and combined short flags. Suppression keeps the comparison status and uses separator lines when common words or both changed sides are hidden.

Safe Bash compares complete binary words, including bytes after an embedded NUL, in both its TypeScript and native Rust implementations. This intentionally differs from GNU wdiff 1.2.2 with GNU diff 3.10: GNU wdiff invokes diff without `-a` and skips its binary-difference report, so it can output the second input unchanged and return status 0 despite differing words. For example, comparing bytes `[97, 0, 98]` (`a\0b`) with `[97, 0, 99]` (`a\0c`) produces `[-a\0b-]{+a\0c+}` and status 1 in Safe Bash; GNU wdiff returns `a\0c` and status 0. Here `\0` represents a literal NUL byte. With `-i`, ASCII case is ignored but non-ASCII byte differences after NUL still count. Callers checking exit status should expect these binary changes to return 1 in Safe Bash.

Safe Bash compares complete binary words, including bytes after an embedded NUL, in both its TypeScript and native Rust implementations. This intentionally differs from GNU wdiff 1.2.2 with GNU diff 3.10: GNU wdiff invokes diff without `-a` and skips its binary-difference report, so it can output the second input unchanged and return status 0 despite differing words. With `-i`, Safe Bash ignores ASCII case but still detects non-ASCII byte differences after NUL.

For example, comparing bytes `[97, 0, 98]` (`a\0b`) with `[97, 0, 99]` (`a\0c`) produces `[-a\0b-]{+a\0c+}` and status 1 in Safe Bash; GNU wdiff returns `a\0c` and status 0. Here `\0` represents a literal NUL byte. Callers checking exit status should expect these binary changes to return 1 in Safe Bash.

`-t` / `--terminal` and its compatibility alias `-K` use ANSI underline/standout for `TERM=ansi`, `vt100`, `xterm`, `screen`, or `tmux` (including xterm/screen/tmux suffixes). `TERM=dumb` keeps text markers; missing or unsupported terminals return status 2. This portable runtime does not consult the host termcap database. `-a` / `--auto-pager` keeps output streamed: it does not launch a pager or execute `PAGER`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
