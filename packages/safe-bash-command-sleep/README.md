# sleep

Leave time between repeated operations in a script. `sleep` supplies a simple pause for polling and paced workflows, so the script can express its timing without implementing its own waiting loop.

Choose familiar duration suffixes to keep the intended interval visible beside the work it controls.

```mermaid
flowchart LR
    Need["One polling attempt finishes"] --> Action["sleep: wait for the chosen interval"]
    Action --> Result["The next attempt can begin"]
```

| Task               | Command     |
| ------------------ | ----------- |
| Wait one second    | `sleep 1`   |
| Wait half a second | `sleep 0.5` |
| Wait one minute    | `sleep 1m`  |
| Wait until cancelled | `sleep inf` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sleepCommands } from "@poe-platform/safe-bash/commands/sleep";

shell.use(sleepCommands());
const result = await shell.exec("sleep 1");
console.log(result.stdout);
```

## Behavior and limits

The command follows GNU coreutils 9.7 option and diagnostic conventions: `--help` and `--version` accept unambiguous abbreviations, and invalid intervals are quoted and reported together before any wait starts. Help describes duration suffixes and summing; version output identifies the Safe Bash implementation and its GNU compatibility target.

Durations accept both `.` and the decimal separator selected by `LC_ALL`, `LC_NUMERIC`, or `LANG`, in that order. For example, `LC_NUMERIC=de_DE.UTF-8 sleep 1,5` waits one and a half seconds. Unset or unsupported locales use `.`.

Durations are summed as floating-point seconds and passed to the scheduler without rounding up to whole milliseconds. Values below floating-point range become zero. Actual wakeup precision depends on the host timer.

Positive infinity (`inf` or `infinity`) and overflowing durations wait until cancelled. Long waits use bounded timer intervals. Waiting participates in the command’s cancellation signal. It does not launch a host sleep process.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
