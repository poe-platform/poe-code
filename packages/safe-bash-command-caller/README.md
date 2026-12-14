# caller

Locate the function or sourced script that called the current shell code. Add useful call-site diagnostics to virtual shell functions.

```mermaid
flowchart LR
    Input["Active call stack"] --> Command["caller"]
    Command --> Output["Line, function and filename"]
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

Safe Bash supplies its active call stack automatically. Missing frames return status 1. Custom hosts can use `callerCommands({ frames })` or `createCallerCommand` with explicit frames and argument/output byte limits; those frames describe the supplied execution context, not the host JavaScript stack.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
