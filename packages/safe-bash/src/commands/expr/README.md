# expr

Evaluate arithmetic, comparisons, and string expressions in shell scripts.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["expr"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
expr 6 \* 7
```

Shell quoting still applies. Escape multiplication so the shell passes it as an argument.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [expr guide](../../../../safe-bash-command-expr/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
