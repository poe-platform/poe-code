# csvgrep

Pull the relevant records out of a CSV export while respecting its columns. For example, select rows whose status cell matches a value without also matching that word in an unrelated notes field.

Text, value-list, and supported regex matching operate on parsed cells, giving downstream analysis a filtered table with its CSV structure intact.

```mermaid
flowchart LR
    Input["CSV records with several different fields"] --> Action["Match values in selected cells"]
    Action --> Result["The rows relevant to the investigation"]
```

| Task                    | Use                                          |
| ----------------------- | -------------------------------------------- |
| Match a city            | `csvgrep -c city -m York /input.csv`         |
| Match any selected cell | `csvgrep -a -c name,city -m York /input.csv` |
| Exclude matching rows   | `csvgrep -i -c city -m York /input.csv`      |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { csvgrepCommands } from "@poe-platform/safe-bash/commands/csvgrep";

shell.use(csvgrepCommands());
const result = await shell.exec("csvgrep -c city -m York", {
  stdin: "name,city\nAlice,York\nBob,Paris\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Choose substring `-m`, exact membership from file `-f`, or the supported Python-regex subset `-r`. `(?i)` supports Unicode case matching and numeric and mixed-case ranges, preserving punctuation within ranges such as `[A-z]`. Patterns can use Unicode `\w`, named and numbered captures and backreferences, scoped flags such as `(?i:word)`, and verbose `(?x)` patterns. Matching remains subject to work and retained-memory limits. Regex takes precedence over file matching, which takes precedence over substring matching. Every `-f` path must be readable, including earlier repeated paths and files superseded by regex or names mode. Only the final match file is read, after the CSV header and selected columns are validated. `-a` means any selected cell and `-i` negates the aggregate result. Quoting modes `2` and `4` retain unquoted numbers: substring and regex predicates reject numeric cells, while match-file entries match only strings. Quoted numbers remain searchable text.

Select columns by name, position, or inclusive ranges such as `1:2` and `1-`. Reversed ranges select no columns. With `--zero`, positions start at zero, but an omitted range start still defaults to `1`, matching csvkit.

Named `.gz`, `.bz2`, `.xz`, and `.zst` CSV files are decompressed inside the virtual filesystem with bounded input and decoding. Standard input and match-list files remain plain text.

Long options accept unambiguous prefixes, such as `--col city --mat=York`, `--nam`, and `--verb`. Ambiguous prefixes such as `--no`, `--v`, `--ve`, and `--ver` are argument errors.

`-v`/`--verbose` (or `verbose: true` in the typed API) is accepted for csvkit compatibility, including grouped short options such as `-vn`. Successful filtering, column-name listing, and BOM output are unchanged. Errors remain virtual diagnostics without host tracebacks.

Input dialect and field-size controls are explicit; there is no automatic delimiter sniffing. `-K`/`--skip-lines` accepts signed Python decimal integers, including Unicode digits and single underscores between digits; nonpositive counts skip no lines. Counts must fit JavaScript’s safe-integer range. `-z`/`--maxfieldsize` accepts Python decimal integer syntax, including signs, single underscores between digits, Unicode decimal digits, and surrounding whitespace. Values must fit JavaScript’s safe-integer range (±9,007,199,254,740,991); the field cap must be nonnegative, as in the typed API’s `dialect.fieldCharacters`. Character caps and configured byte limits both apply. Default decoding is UTF-8 with BOM handling. Use `--add-bom` to prefix output with a UTF-8 BOM for Excel, `-V`/`--version` to show the csvkit compatibility version, and `--help` to list selection and dialect controls. The typed `csvgrep(context, invocation)` API accepts the same selection and dialect options, including `addBom` and `version`. Empty filtering input emits one newline; names mode requires a header. `--names` reads only that header and ignores `--linenumbers`; `--zero` changes the displayed column indices.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
