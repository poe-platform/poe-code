# rg

Help an agent find the relevant lines before opening whole files. `rg` searches a virtual workspace with patterns and traversal filters, reducing a code or document investigation to matching locations and excerpts.

Use it to locate a configuration key, trace references to a symbol, or narrow a search to selected file types. Capture replacements can shape the reported matches for another pipeline step.

```mermaid
flowchart LR
    Need["Workspace and a question about its contents"] --> Action["rg: search selected files and patterns"]
    Action --> Result["Locations and excerpts to investigate"]
```

| Task                       | Command                                |
| -------------------------- | -------------------------------------- |
| List available file types | `rg --type-list` |
| Define a custom file type | `rg --type-add 'notes:*.note' -t notes TODO` |
| Replace a built-in type | `rg --type-clear rust --type-add 'rust:*.custom' -t rust TODO` |
| Find numbered matches      | `rg -n TODO src`                       |
| Show colored grouped matches | `rg -p TODO src` |
| Emit editor locations | `rg --vimgrep TODO src` |
| Search literal text        | `rg -F 'hello world' notes.txt`        |
| Search UTF-16 text         | `rg -E utf-16le TODO notes.txt`       |
| Search compressed text      | `rg -z TODO logs.gz`                  |
| Search converted documents  | `rg --pre extract --pre-glob '*.pdf' TODO .` |
| Print capture replacements | `rg 'item ([0-9]+)' -r '$1' notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { rgCommands } from "@poe-platform/safe-bash/commands/rg";

shell.use(rgCommands());
const result = await shell.exec("rg -n TODO src");
console.log(result.stdout);
```

## Behavior and limits

File discovery honors `.gitignore`, `.git/info/exclude`, `.ignore`, and `.rgignore`. Global Git ignores use `core.excludesFile` from the virtual `HOME` or `XDG_CONFIG_HOME` Git config, falling back to `git/ignore` in the virtual config directory. `--no-ignore-global` disables global rules. These reads stay within the supplied filesystem. Native filename bytes are preserved during traversal and text output; JSON paths use base64 `bytes` when the name is not valid UTF-8.

Use `rg --indexed --no-ignore -F -n 'literal text' directory` to query a filesystem's candidate index. It requests at most 100 candidates (or the configured `maxFiles`, if smaller) below one explicit directory and verifies their current contents with the normal matcher. A plain pattern without regex operators also works. Hidden paths remain excluded unless `--hidden` is set, and symlinks are never followed. Case selection, context, counts of matching lines, JSON, and normal output formatting still work; statistics describe only the candidates searched.

An index can omit new, unindexed, or truncated results. Incomplete searches print a diagnostic and exit 2 even with `--quiet` or `--no-messages`; a missing match does not prove absence. Stale candidates make the search incomplete while preserving other verified matches. Unsupported providers and options fail without a directory traversal fallback. Indexed mode requires `--no-ignore` and rejects pattern files, multiple patterns or directories, inversion, files without matches, zero counts, passthrough, glob/type/depth/size filters, sorting, Perl/multiline matching, NUL-delimited records, explicit decoding, and preprocessing or decompression. Ordinary exact search remains unchanged without `--indexed`.

Use `--color=always` (or `ansi`) to emit ANSI colors, and `--colors=match:fg:blue` to customize them. `--color=auto` and `never` keep the virtual byte stream plain. `--passthru` also prints nonmatching lines; `--field-match-separator`, `--field-context-separator`, and `--path-separator` customize text output without changing JSON paths. Human and JSON statistics report measured search and total elapsed time.

Replacements change displayed output, not the source file. `rg` is included in the agent command collections; use `replace: true` only when intentionally replacing that registration. The default regex executor is bounded; configure input, pattern, file-count and output limits for your workload.

Regex shorthands `\d`, `\s`, and `\w` use Unicode properties. Use scoped flags such as `(?-u:\d+)` for ASCII digits, `(?x)` for whitespace and comments in patterns, and `(?U)` for ungreedy repetition. Bracket classes support intersection (`&&`), subtraction (`--`), and symmetric difference (`~~`), for example `[a-z&&[^aeiou]]`.

UTF-8 and UTF-16 byte-order marks are detected before binary-file filtering. Use `-E`/`--encoding` for a text encoding supported by the runtime’s `TextDecoder`, `--encoding=none` to search raw bytes, or `--no-encoding` to restore automatic detection. Decoded results and byte offsets use UTF-8. File and line limits also apply to decoded content.

`--pre COMMAND` searches the output of a registered virtual command, passing the file path as one literal argument and the file contents as stdin. Repeat `--pre-glob` to select files; prefix a glob with `!` to exclude it. Stdin searches bypass preprocessing. `-z`/`--search-zip` selects a registered `gzip`, `bzip2`, `xz`, `lz4`, `brotli`, `zstd`, or `uncompress` decoder by filename extension. These commands must be registered in the shell. Preprocessing takes precedence over decompression; `--no-pre` and `--no-search-zip` disable them. Transformed output is bounded by `maxFileBytes`; unavailable or failing commands report an error.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
