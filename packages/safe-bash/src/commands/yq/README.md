# yq

Query and update YAML documents using the supported Mike Farah command profile.

```mermaid
flowchart LR
    Input["Virtual input"] --> Work["yq"]
    Work --> Output["Output or virtual-file changes"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
yq ".name" /work/config.yaml
```

YAML evaluation requires the optional yaml peer. Limits are unlimited unless explicitly configured.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [yq guide](../../../../safe-bash-command-yq/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
