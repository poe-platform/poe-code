# seq

Generate the numbers a batch job needs instead of writing them out. `seq` supplies loop iterations, numbered labels, or test input with a chosen start, step, and end.

Separators and numeric formats let the sequence fit directly into the next command’s input.

```mermaid
flowchart LR
    Need["Batch range and numbering rule"] --> Action["seq: generate the sequence"]
    Action --> Result["Numbers ready for a loop or pipeline"]
```

| Task                  | Command          |
| --------------------- | ---------------- |
| Count to five         | `seq 5`          |
| Count by twos         | `seq 2 2 10`     |
| Use a comma separator | `seq -s ',' 1 5` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { seqCommands } from "@poe-platform/safe-bash/commands/seq";

shell.use(seqCommands());
const result = await shell.exec("seq 5");
console.log(result.stdout);
```

## Behavior and limits

Numeric locale controls decimal punctuation and apostrophe-flag digit grouping through `LC_ALL`, `LC_NUMERIC`, then `LANG`. Operands accept either the locale decimal separator or a dot, without thousands separators. For example, `LC_NUMERIC=de_DE.UTF-8 seq -f "%'.1f" 1000,5 1000,5` prints `1.000,5`. Locale punctuation and grouping sizes use the runtime’s Intl locale data; C, POSIX, and unsupported locales use dots without grouping. Leading whitespace in numeric operands is accepted; trailing whitespace is rejected. Infinity operands (`inf` or `infinity`, with an optional sign) support open-ended sequences such as `seq 1 inf`; cancellation and configured output, record, and step limits still apply. NaN operands are rejected.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
