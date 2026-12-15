# alias

Give a repeated command a short, memorable name so an agent or script does not have to reproduce the same flags every time. For example, keep a preferred directory listing behind `ll` and inspect its expansion when you need to understand what will run.

Aliases stay with the Safe Bash session, so each workspace can have its own shortcuts without changing the host shell.

```mermaid
flowchart LR
    Input["A command and its usual flags"] --> Action["alias: name the repeated invocation"]
    Action --> Result["A shortcut for later session commands"]
```

| Task               | Use                |
| ------------------ | ------------------ |
| Define a shortcut  | `alias ll='ls -l'` |
| Inspect a shortcut | `alias ll`         |
| List aliases       | `alias`            |

## Use it in a shell

```sh
shopt -s expand_aliases
alias ll='ls -l'
ll /work
```

Run these lines in a Safe Bash session with `ls` registered. The shell's builtin uses its own alias map. For a custom command host, import `createAliasCommand`, `createAliasCommands`, or `aliasCommands` from `@poe-platform/safe-bash/commands/alias`.

## Behavior and limits

Safe Bash owns the active alias map and expands aliases when `shopt -s expand_aliases` is enabled. A standalone `createAliasCommand({ aliases })` can use an explicit map; it does not automatically share a shell's alias state. Use `alias --help` for Bash help (exit status 2). Invalid options print usage; operands such as `=value` look up that literal alias name. Argument bytes and retained alias bytes have independent limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
