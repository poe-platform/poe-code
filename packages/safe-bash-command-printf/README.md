# printf

Produce exactly the text format the next step expects. `printf` combines values with explicit separators, numeric formats, quoting, and line endings, saving scripts from piecing together fragile output with several commands.

Use it to build aligned reports, generate records for a pipeline, or emit a value without an unwanted newline.

```mermaid
flowchart LR
    Need["Values and a required output format"] --> Action["printf: format each value"]
    Action --> Result["Records ready for the next command"]
```

| Task                     | Command                              |
| ------------------------ | ------------------------------------ |
| Format a decimal value   | `printf '%10s: %.2f\n' total 12.375` |
| Quote a shell value      | `printf '%q\n' 'a b'`                |
| Print hexadecimal floats | `printf '%#.3a\n' 1.5`               |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { printfCommands } from "@poe-platform/safe-bash/commands/printf";

shell.use(printfCommands());
const result = await shell.exec("printf '%10s: %.2f\\n' total 12.375");
console.log(result.stdout);
```

## Behavior and limits

Shell variable assignment with `printf -v name` and `%n` is supported when running through Safe Bash’s shell. The standalone `createPrintfCommand()` factory has no shell variable store: it reports an error for `-v` or a named `%n` assignment and leaves the environment unchanged. Hosts calling `formatPrintf()` directly must supply its `assignCount` callback for named `%n` assignments. A `%n` without a destination consumes no output and makes no assignment.

Width and precision have no default policy quotas. Set `limits.maxWidth` and `limits.maxPrecision` to enforce caller limits; omitted values and `Infinity` leave them unbounded. `maxWidth` also applies inside timestamp formats. Numeric formatting retains the Wasm ABI ranges: unsigned 32-bit width and nonnegative signed 32-bit precision. Actual runtime memory and string capacities still apply. Floating operands are scanned in bounded chunks, so leading zeroes and long significands do not impose an operand-length cutoff. Ordinary string precision counts bytes; wide formats count characters in the selected character encoding.

Shell integrations can identify factory-owned formatters with `printfCommandLimits.get(command.execute)`. It returns the command's immutable configured limits, including after registration through `CommandRegistry` or the plugin; custom command handlers have no entry.

For resumable shell execution, `advancePrintf(context, cursor, shellStartedAt, limits)` formats one literal or directive per call. Start with `{ offset: 0, argument: 1, passStart: 1, count: 0, exitCode: 0, stopped: false }`. It returns `continue`, `count` (a `%n` destination and byte count), or `done` (an exit code). The cursor is JSON-safe. Retain the original arguments, environment, shell start time and limits alongside it, and commit output and count assignments together with the cursor before resuming. The existing `formatPrintf` runs these same steps to completion with buffered output.

`LC_ALL`, then `LC_NUMERIC`, then `LANG` select decimal separators and apostrophe (`'`) digit grouping from the runtime’s locale data. For example, `LC_NUMERIC=de_DE.UTF-8 printf "%'d %.1f\n" 1234567 1,5` prints `1.234.567 1,5`. C/POSIX and unsupported locales use a period without grouping. Group separators are not accepted in numeric operands.

`LC_ALL`, then `LC_TIME`, then `LANG` select timestamp names, composite formats, eras (`%E`) and alternative digits (`%O`) from the shared glibc locale data. For example, `LC_TIME=fr_FR.UTF-8 printf '%(%A %B)T\n' 1704450030` prints `vendredi janvier` in UTC.

Character conversion uses `LC_ALL`, then `LC_CTYPE`, then `LANG`. C/POSIX use ASCII; locales without a codeset retain the UTF-8 default. Explicit codesets support UTF-8, ASCII, ISO-8859-1/2/15, Windows-1252, EUC-JP and Shift_JIS; other codesets report an error. Unicode escapes, quoted numeric operands, shell quoting and wide formats use that encoding while `%s` preserves operand bytes. Timestamp output uses the independent `LC_TIME` codeset. Supply legacy operands as bytes; JavaScript strings enter the shell as UTF-8.

Repeated formats batch adjacent output into chunks of at most 16 KiB. Diagnostics, count assignments, parent output limits, and pipes retain their output boundaries.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
