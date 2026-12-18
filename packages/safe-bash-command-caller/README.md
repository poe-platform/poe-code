# caller

Make a shell helper's diagnostic point back to the code that invoked it. `caller` reports the active call site, so a failure in a shared function or sourced script can include a useful line and filename instead of only the helper's own error message.

Inspect outer frames when you need to trace how the workflow reached that function.

```mermaid
flowchart LR
    Input["A diagnostic inside a shared shell helper"] --> Action["Read the selected invocation frame"]
    Action --> Result["A line and file to investigate"]
```

| Task                      | Use        |
| ------------------------- | ---------- |
| Show current call site    | `caller`   |
| Include the function name | `caller 0` |
| Inspect an outer frame    | `caller 1` |

## Use it in a shell

```sh
report_caller() {
  caller 0
}
report_caller
```

Run this in a Safe Bash session. For a custom command host, import `createCallerCommand`, `createCallerCommands`, or `callerCommands` from `@poe-platform/safe-bash/commands/caller` and supply the frames you want to expose.

## Behavior and limits

Safe Bash supplies its active call stack automatically. Missing frames return status 1. `caller --help` prints builtin help to standard output and returns status 2, even without active frames. Otherwise, with no active frames, `caller` returns status 1 without output before parsing operands, including invalid ones. Custom hosts can use `callerCommands({ frames })` or `createCallerCommand` with explicit frames and argument/output byte limits; those frames describe the supplied execution context, not the host JavaScript stack. Output and diagnostics reserve shared working memory before formatting and encoding, and retain that reservation until the output sink finishes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
