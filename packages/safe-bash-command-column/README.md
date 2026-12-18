# column

Make a script's tabular output readable at a glance. `column` aligns fields so people can compare names, statuses, and values without mentally following uneven whitespace across each row.

Use it at the end of a reporting pipeline to turn machine-oriented records into a terminal summary or a text attachment.

```mermaid
flowchart LR
    Input["Report rows with uneven field widths"] --> Action["Measure and align displayed columns"]
    Action --> Result["A table readers can scan and compare"]
```

| Task               | Use                       |
| ------------------ | ------------------------- |
| Align a table      | `column -t /rows.txt`     |
| Choose a separator | `column -t -s, /rows.csv` |
| Show parent/child rows | `column --tree-id 1 --tree-parent 2 --tree 3` |
| Read a pipeline    | `column -t`               |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { columnCommands } from "@poe-platform/safe-bash/commands/column";

shell.use(columnCommands());
const result = await shell.exec("column -t", {
  stdin: "name count\napples 10\npears 20\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Table mode measures displayed width, preserving UTF-8 format characters such as emoji joiners without counting them as columns. Invalid UTF-8 and nonprinting controls appear as per-byte `\xHH` escapes in human-readable output. JSON tables preserve valid control characters through JSON escaping. Use `-t -s ''` or `-t --separator=` to keep each complete record as one field. In list mode, input and output separator options are accepted and ignored. Input, output, and formatting-work limits are configurable through the exported command options.

Use `--tree` (`-r`) to render a column as an ASCII tree. Supply the ID column with `--tree-id` (`-i`) and the parent column with `--tree-parent` (`-p`); selectors accept column names or numbers. Tree output enables table mode. Hide the relationship columns with `--table-hide 1,2`. Children can precede their parents; missing parents become roots, and links that would create cycles are ignored. Duplicate IDs use the first occurrence. Tree indices, traversal, and indentation obey the configured resource limits.

Use `-c` / `--output-width` to set the layout width and `-L` / `--keep-empty-lines` to retain blank input rows. The deprecated aliases `--columns` and `--table-empty-lines` are also supported. `-V` / `--version` identifies the Safe Bash implementation without reading input.

Use `-C name=ITEM,width=12 -C name=COUNT,right` to add column width hints. Absolute hints add padding without clipping longer values; fractions such as `width=0.5` guide layout relative to `-c`. Combine hints with `wrap` or `trunc` to fit long values, or `strictwidth` to allow headings to exceed the measured column width. Widths must be finite, nonnegative decimals within the configured width limit.

Use `-c 0` or `-c unlimited` to remove the table output-width restriction, including with wrapping and truncation options. In list mode these values print one record per line. Configured resource limits still apply.

Use `-J -C name=COUNT,json=number` for typed JSON. Column definitions accept `json=string` (the default), `number`, `boolean`, `array-string`, and `array-number`. Numbers retain their input spelling and precision. Booleans are false for empty values or values beginning with `0`, `N`, or `n`; other values are true. Like util-linux 2.39.3 column, both array types contain a single string value (or null for an empty cell).

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.

Input records and output buffers share the owning invocation’s memory budget. Consumed byte records release their reservations during streaming, including on failure or cancellation.
