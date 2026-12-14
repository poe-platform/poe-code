# timeout

Put a deadline around a registered shell command while preserving its streams and exit status policy.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["timeout"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
timeout 5s sleep 10
```

Cooperative cancellation depends on the invoked command and its host capabilities. Previously completed effects remain; worker escalation is a separate host-supported boundary.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [timeout guide](../../../../safe-bash-command-timeout/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
