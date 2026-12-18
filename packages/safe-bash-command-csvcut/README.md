# csvcut

Give the next step only the CSV fields it needs. Select or reorder named columns to prepare an import, reduce a wide export for review, or build a smaller input for an agent without manually counting commas.

`csvcut` parses CSV quoting, so a comma inside a cell stays part of that cell while the surrounding columns are selected.

```mermaid
flowchart LR
    Input["A wide CSV export"] --> Action["Select and order the required columns"]
    Action --> Result["A focused table for review or import"]
```

| Task                       | Use                             |
| -------------------------- | ------------------------------- |
| List column names          | `csvcut -n /data.csv`           |
| Select columns by name     | `csvcut -c name,city /data.csv` |
| Reorder and repeat columns | `csvcut -c2,1,2 /data.csv`      |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { csvcutCommands } from "@poe-platform/safe-bash/commands/csvcut";

shell.use(csvcutCommands());
const result = await shell.exec("csvcut -c2,1,2", {
  stdin: "a,b\nx,y\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Selectors accept names, positions, and closed ranges. `--zero` uses zero-based positions; `-C` excludes columns, `-H` supplies generated headers, and `-x` drops empty projected rows. With numeric quoting (`-u2` or `-u4`), unquoted zero counts as empty while quoted `"0"` remains text. Input defaults to UTF-8 with BOM handling, or the exported `PYTHONIOENCODING` value when present. `-e`/`--encoding` overrides that default; UTF-16, UTF-32, Windows code pages, and the shared Python text codec aliases are supported. Output remains UTF-8. For example, `csvcut -e windows-1252 -c name /export.csv` reads a Windows CSV export. Dialect options control delimiters, quotes, escapes, and field size. Integer options (`-K`, `-u`, and `-z`) accept Unicode decimal digits, including mixed scripts, with the same numeric and resource limits as ASCII digits. An empty delimiter (`-d ''`, `--delimiter=`, or SDK `dialect.delimiter: ""`) keeps the comma default; `--tabs` takes precedence.

`--help` lists every option and `--version` reports csvkit 2.2.0. Long options accept unambiguous abbreviations, such as `--col=city`; ambiguous prefixes report the matching options. `-v`/`--verbose` (SDK `verbose: true`) adds the JavaScript runtime stack to failures. Argument and column-selection errors use csvkit diagnostics; sandbox capability and resource-limit failures remain explicit.

Named `.gz`, `.bz2`, and `.xz` files are decompressed automatically before CSV parsing. An omitted operand, `-`, or an empty path reads standard input (including SDK `filePath: ""`). Standard input stays uncompressed; pipe through `gunzip`, `bunzip2`, or `unxz` first when needed. Compressed and expanded input remain subject to the configured limits.

Named files use text-file newline translation: CRLF and CR become LF, and NUL characters are removed after decoding. Standard input retains its existing stream behavior.

The typed `csvcut(context, invocation, options)` SDK shares the command implementation. The header and each projected row are written as input arrives, with caller-defined limits and output backpressure. A later input error or exhausted limit returns a failure status while preserving complete rows already written. This is a defined csvkit-compatible profile; unsupported encodings and selector forms fail rather than silently changing the input.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
