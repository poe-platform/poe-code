# Read text with less and more

Start reading a log at a known line or pattern instead of printing everything before it. The shared pager engine powers `less` and `more` with noninteractive output, so the relevant remainder can go straight to another command or an agent response.

Both commands read the shell's virtual files and reuse resource settings. Consult their supported options when choosing line selection, search, or numbering for a workflow.

```mermaid
flowchart LR
    A["A long log or report"]
    B["Choose a starting line or pattern"]
    C["Relevant remainder for inspection"]
    A --> B --> C
```

- Shared `createPagerCommand("less" | "more", options)` factory.
- Common `PagerOptions`, `PagerLimits`, and compatibility aliases.
- Unformatted file and stdin input streams byte for byte, so a downstream command such as `head` can stop large file reads early.

## Use it

Register [less](../safe-bash-command-less/README.md) or [more](../safe-bash-command-more/README.md), then read a file:

```sh
less report.txt
more report.txt
```

## Behavior and limits

`less` reads each named path once in first-occurrence order, including relative spellings such as `report` and `./report` and file or directory symlinks to the same canonical pathname. Hardlinks and independent files with identical content remain separate inputs. Repeated `-` operands consume stdin once. `more` retains repeated named-file operands. The synchronous less evaluator recognizes exact repeated names; its caller-supplied reader has no filesystem path resolver.

`less` uses `+LINE`, `+G` (last line), or `+/PATTERN` to select the starting point in the first file; use `++` instead of `+` to repeat the command for every file. `more` applies startup selection to every file and prints a filename banner for every explicit file, including a single file. Stdin-only input has no banner. Searches use basic regular expressions in `more` and extended regular expressions in `less`. Numbering and blank-line squeezing restart for each file. A missing pattern reports `Pattern not found`, retains the file output, and sets exit status 1. Use the command pages for other supported flags and display behavior. These virtual commands do not launch the host’s interactive pager. Unknown options and unsupported `+` commands fail before reading input. Tag lookup (`-t`) and logfile output (`-o`/`-O`) are unsupported. `-p` and `--pattern` require a pattern argument. Supported long options accept unique abbreviations. An uppercase initial selects the uppercase variant: `--LINE-NUMBERS`, `--Line-numbers`, and `--LINE-NUM` all enable numbering. Ambiguous prefixes such as `--qui` fail before reading input. Familiar display flags such as `-FRX`, `--quiet`, and `--quit-at-eof` remain accepted for noninteractive output. Configure the command’s resource limits for large inputs.

`less` reads supported default options from `LESS` before command-line options. Flags may omit the leading dash; string arguments end at `$` or the end of `LESS`. For example, `LESS='-pERROR details$ -N'` selects a pattern containing a space and numbers the output. Command-line options override defaults; `-+N`, `-+s`, and `-+i` reset numbering, blank squeezing, and case folding.

`more` reads default options from `MORE` before command-line options. Separate options with spaces, tabs, or newlines; shell quoting and expansion do not apply. For example, `MORE="-s +2"` starts at line two and squeezes blank lines. Command-line startup selections override defaults, and filenames in `MORE` are ignored.

Formatting and selection preserve the original bytes. Buffered input, decoded search text, line-number prefixes and filename banners share the command’s optional live-memory budget; reservations retire after use, including failures and cancellation. Input remains unlimited unless an input limit or execution budget is supplied. Searches use `LESSCHARSET`, then a single-byte `LESSCHARDEF` mode, then the encoding suffix of `LC_ALL`, `LC_CTYPE`, or `LANG` in that order. Without these settings, searches use UTF-8. Latin-1 (`latin1`/`iso8859`), ASCII, Latin-9, Windows (`windows`, meaning Windows-1251), and other ASCII-compatible platform `TextDecoder` encodings are supported; unsupported search encodings fail before input is read. Terminal character highlighting and binary-display formats do not apply to this byte-preserving output. `more` uses the same locale precedence for searches but does not read `LESS` or the `LESSCHAR*` settings.

See [Safe Bash](../safe-bash/README.md) for registration and execution.
