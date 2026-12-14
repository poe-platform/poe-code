# yq

Read a setting or update a structured YAML document without editing it as raw lines. `yq` brings the supported Mike Farah command profile into virtual-file workflows, so configuration processing can stay in a shell script.

```mermaid
flowchart LR
    Input["YAML document and expression"] --> Work["yq"]
    Work --> Output["Selected values or updated configuration"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
yq ".name" /work/config.yaml
```

YAML evaluation requires the optional yaml peer. Limits are unlimited unless explicitly configured.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [yq guide](../../../../safe-bash-command-yq/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
