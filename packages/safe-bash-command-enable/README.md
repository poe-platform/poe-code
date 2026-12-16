# enable

Control how a script resolves a builtin name inside its Safe Bash session. `enable` can inspect, disable, or restore builtins, which helps when exercising command-lookup behavior or letting a registered executable handle a name instead.

The change belongs to the shell's builtin state, so the workflow can inspect and adjust its own resolution behavior.

```mermaid
flowchart LR
    Input["A builtin name involved in command lookup"] --> Action["Inspect, disable, or restore that builtin"]
    Action --> Result["Subsequent calls use the chosen resolution"]
```

| Task              | Use              |
| ----------------- | ---------------- |
| List all builtins | `enable -a`      |
| List special builtins | `enable -s`  |
| Disable a builtin | `enable -n echo` |
| Restore it        | `enable echo`    |
| Show builtin help | `enable --help`  |

## Use it in a shell

```sh
enable -a
enable -n echo
enable echo
```

Run these in a Safe Bash session to inspect and change its builtin set. Custom command hosts can import `enableCommands` and the command factories from `@poe-platform/safe-bash/commands/enable`.

## Behavior and limits

Safe Bash supplies the builtin inventory and shell-local disabled set. A disabled builtin falls through to normal executable lookup; subshells inherit their own copy of the set. `-p` prints without changing state. `-s` filters listings to Bash special builtins and combines with `-a`, `-n`, and `-p`; `enable -sn` lists disabled special builtins. `--help` prints Bash builtin help to stdout and returns status 2, matching Bash. Invalid options print a diagnostic and usage to stderr. Native shared-library loading (`-f` and `-d` in the Bash help) remains unsupported. Custom hosts can supply inventory and limits through the command factories.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
