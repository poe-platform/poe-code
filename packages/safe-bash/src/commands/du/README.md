# du

Find which directories account for a workspace's size before choosing what to inspect or clean up. `du` reports usage through the shell's filesystem provider, using the size information that provider can supply.

```mermaid
flowchart LR
    Input["Workspace directories"] --> Work["du"]
    Work --> Output["Usage totals to guide inspection"]
```

## Use it in Safe Bash

After registering the command plugin, pass ordinary shell syntax to `shell.exec()`:

```sh
du -s /work
```

Default accounting uses provider-reported allocation. Missing allocation is unknown; it must not be invented from logical file size.

## Setup and supported options

This directory exposes Safe Bash's adapter for the command. The [du guide](../../../../safe-bash-command-du/README.md) contains public imports, plugin registration, examples, and supported flags. Command behavior lives in that package.
