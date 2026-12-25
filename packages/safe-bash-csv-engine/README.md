# CSV parsing and column selection

Extract useful columns from a CSV export without mistaking quoted commas or embedded newlines for record boundaries. This engine reads rows incrementally and shares CSV dialect handling, text decoding, and writing across Safe Bash's CSV tools.

Use it to build a column selector or a row-processing command with explicit byte and work accounting, rather than duplicating a CSV parser for each tool.

```mermaid
flowchart LR
    A["CSV bytes and dialect"]
    B["Rows or incremental field events"]
    C["Selected cells and serialized CSV"]
    A --> B --> C
```

| Need                | API                                  |
| ------------------- | ------------------------------------ |
| Parse rows          | `CsvParser.push`, `CsvParser.end`    |
| Stream large fields | `text`, `field`, and `row` callbacks |
| Select columns      | `selectColumns`, `resolveColumns`    |
| Write a row         | `serializeRow`                       |
| Infer a dialect     | `/sniffer`                           |
| Decode legacy text  | `/text-decoder`                      |

## Use it

For application workflows, use [csvcut](../safe-bash-command-csvcut/README.md), [csvgrep](../safe-bash-command-csvgrep/README.md), or [csvkit](../safe-bash-command-csvkit/README.md):

```sh
csvcut -c name,total sales.csv
```

Internal consumers choose a `CsvDialect` and supply a `CsvBudget`. Set `encoding` to `cp950` (also `950` or `ms950`) for Windows Traditional Chinese CSV files; CP950 preserves its mappings separately from Big5 and rejects invalid or truncated input. Event callbacks let callers spool large fields without building row arrays; drain queued callback work before pushing the next input chunk.

## Behavior and limits

The default permissive UTF-8-sig profile accepts some malformed quote endings; choose `utf8-sig-strict-v1` for strict quote closure and NUL rejection. Limits default to `Infinity` and cover input, output, retained data, fields, cells, and work. Field byte limits count UTF-16 storage; character limits count Unicode characters. Quoting modes 2 and 4 retain unquoted numbers as numeric cells, including Unicode decimal digits; `serializeRow` formats them as Python-style floats. Null and empty values both appear as empty strings. This is not a claim of complete Python CSV compatibility or RFC 4180 strictness. Dispose both parser and budget after use.

See [the parser and types](src/index.ts) for dialect and selector contracts.
