# timeout

Put an explicit waiting policy around a command that may take too long. `timeout` forwards the child’s output and requests cancellation when its deadline expires, letting a script distinguish a timed-out operation from ordinary completion.

Use it when a workflow should give a cooperative command a fixed interval before moving into its failure handling. It does not forcibly terminate native processes.

```mermaid
flowchart LR
    Need["Command with an allotted duration"] --> Action["timeout: run and request cancellation on expiry"]
    Action --> Result["Completion or a timeout status to handle"]
```

| Task                            | Command                                 |
| ------------------------------- | --------------------------------------- |
| Limit a command to five seconds | `timeout 5s sleep 10`                   |
| Keep the child status           | `timeout --preserve-status 5s sleep 10` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { timeoutCommands } from "@poe-platform/safe-bash/commands/timeout";

shell.use(timeoutCommands());
const result = await shell.exec("timeout 5s sleep 10");
console.log(result.stdout);
```

The example also needs the `sleep` command registered in the shell.

## Behavior and limits

Timeout is cooperative: the portable path requests cancellation through `AbortSignal`, without delivering virtual or native process signals or running signal traps. Expiry normally returns 124; `--preserve-status` retains the child's result, or returns 143 when the child throws the deadline cancellation. A zero or infinite duration disables the deadline. `--signal=0` records expiry without cancelling the child.

Durations accept decimal and hexadecimal fractions with optional `s`, `m`, `h`, or `d` suffixes. Both `.` and the decimal separator selected by `LC_ALL`, `LC_NUMERIC`, then `LANG` are accepted; unset or unsupported locales use `.`. Fractional milliseconds reach the scheduler or trusted host policy unchanged, subject to the host timer’s resolution. Floating-point underflow to zero disables the deadline.

For an active deadline, explicit nonzero `--signal` (including TERM, ignored signals and STOP), `--foreground`, and nonzero `--kill-after` require a trusted host `killAfterPolicy`. Without that policy, timeout returns 125 before starting the child. The policy owns signal delivery, dispositions, foreground targeting, escalation and cleanup; these are not emulated by cancellation. Disabled deadlines run the child without requiring these capabilities. Register the child command separately.

Long options accept unambiguous prefixes, such as `--preserve` and `--sig=TERM`; `--ver` is ambiguous between `--verbose` and `--version`.

Use `timeout --help` for supported options, duration units and exit statuses. Invalid arguments name the offending value and point to that help. `--verbose` reports the command and signal at expiry, even while waiting for the child to finish; portable diagnostics identify cooperative cancellation rather than claiming process signal delivery.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
