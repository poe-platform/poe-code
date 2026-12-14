# which

Find commands using the invocation search path and the shell command registry.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["which"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
which printf
```

Lookup uses virtual paths and provider access semantics. Finding a command does not prove that a later invocation will succeed.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [which guide](../../../../safe-bash-command-which/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
