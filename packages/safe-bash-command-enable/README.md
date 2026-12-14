# enable

Control which shell builtins a Safe Bash session can use. Inspect the current builtin set, disable a name, or restore it for subsequent commands.

```mermaid
flowchart LR
    Input["Builtin inventory and policy"] --> Command["enable"]
    Command --> Output["Updated shell lookup"]
```

| Task              | Use              |
| ----------------- | ---------------- |
| List all builtins | `enable -a`      |
| Disable a builtin | `enable -n echo` |
| Restore it        | `enable echo`    |

## Use it in a shell

```sh
enable -a
enable -n echo
enable echo
```

Run these in a Safe Bash session to inspect and change its builtin set. Custom command hosts can import `enableCommands` and the command factories from `@poe-platform/safe-bash/commands/enable`.

## Behavior and limits

Safe Bash supplies the builtin inventory and shell-local disabled set. A disabled builtin falls through to normal executable lookup; subshells inherit their own copy of the set. `-p` prints without changing state. Native shared-library loading is unsupported. Custom hosts can supply inventory and limits through the command factories.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
