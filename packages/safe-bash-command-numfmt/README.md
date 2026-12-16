# numfmt

Make a storage or throughput report readable without losing the machine-oriented values upstream. `numfmt` turns selected numbers into SI or IEC units at the display step, so readers can compare sizes without counting digits.

It also converts scaled inputs back to numeric values when a later calculation expects raw quantities.

```mermaid
flowchart LR
    Input["Raw sizes or user-supplied scaled values"] --> Action["Convert units and format selected fields"]
    Action --> Result["Readable reports or numbers for calculation"]
```

| Task                           | Use                           |
| ------------------------------ | ----------------------------- |
| Format binary units            | `numfmt --to=iec-i 1048576`   |
| Read scaled input              | `numfmt --from=iec 1M`        |
| Format the second input column | `numfmt --field=2 --to=iec-i` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { numfmtCommands } from "@poe-platform/safe-bash/commands/numfmt";

shell.use(numfmtCommands());
const result = await shell.exec("numfmt --to=iec-i 1048576");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Scale modes include SI, IEC, and IEC-with-i suffixes. `--from-unit` and `--to-unit` accept exact 64-bit unit sizes. `--field`, `--delimiter`, and `--header` select tabular values; rounding modes control conversion.

`numfmt --version` reports `numfmt (safe-bash; GNU coreutils 9.7 target)`, identifying the implementation and its compatibility target.

`LC_ALL`, `LC_NUMERIC`, then `LANG` select decimal separators and digit grouping using the runtime’s locale data. For example, `LC_NUMERIC=de_DE.UTF-8 numfmt --from=si 1,5K` prints `1500`, and `--grouping` formats `1234567,5` as `1.234.567,5`. Grouped input is accepted without `--grouping`; C/POSIX locales use a period and no grouping. Diagnostics remain in English. Unsupported locale names fall back to C formatting, with a warning under `--debug`.

Set limits for record bytes, input/output, field ranges, arguments, empty chunks, and work. They default to `Infinity`. Nested `limits.maxRecordBytes` takes precedence over the legacy top-level option.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
