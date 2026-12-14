# expr

Calculate a value or test a string inside a shell workflow without adding a separate language runtime. `expr` supplies arithmetic, comparisons, and string expressions whose results can feed the next command or branch.

```mermaid
flowchart LR
    Input["Script values and an expression"] --> Work["expr"]
    Work --> Output["A result for the next step or branch"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
expr 6 \* 7
```

Shell quoting still applies. Escape multiplication so the shell passes it as an argument.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [expr guide](../../../../safe-bash-command-expr/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
