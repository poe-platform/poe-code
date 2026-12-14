# numfmt

Turn large numbers into readable SI or IEC sizes, or convert scaled values back to numbers. Apply formatting to arguments or selected columns in a stream.

```mermaid
flowchart LR
    Input["Numbers or tabular records"] --> Command["numfmt"]
    Command --> Output["Scaled and formatted values"]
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

Set limits for record bytes, input/output, field ranges, arguments, empty chunks, and work. They default to `Infinity`. Nested `limits.maxRecordBytes` takes precedence over the legacy top-level option.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
