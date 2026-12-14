# timeout

Request cancellation when a registered command exceeds its time allowance. `timeout` passes through the command's streams and applies the documented exit-status policy, so a cooperative command can report a time limit through normal script control flow.

Use the supported worker escalation path when termination is required; cooperative cancellation alone cannot force unresponsive code to finish.

```mermaid
flowchart LR
    Input["Command with a time allowance"] --> Work["Request cancellation at the deadline"]
    Work --> Output["Status after the command settles"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
timeout 5s sleep 10
```

Cooperative cancellation depends on the invoked command and its host capabilities. Previously completed effects remain; worker escalation is a separate host-supported boundary.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [timeout guide](../../../../safe-bash-command-timeout/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
