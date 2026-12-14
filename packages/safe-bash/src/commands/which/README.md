# which

Check which command a script will resolve before trying to run it. `which` uses the invocation's search path and shell registry, helping diagnose missing tools or a command name that resolves differently than expected.

```mermaid
flowchart LR
    Input["Command name and invocation path"] --> Work["which"]
    Work --> Output["Resolved command or a missing-tool result"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
which printf
```

Lookup uses virtual paths and provider access semantics. Finding a command does not prove that a later invocation will succeed.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [which guide](../../../../safe-bash-command-which/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
