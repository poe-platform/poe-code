# Recursive search

Find the relevant code or document passage before reading entire files. Recursive search combines rg-style patterns, file selection, and result formatting over the virtual workspace, giving a script or agent a focused set of matches to investigate.

```mermaid
flowchart LR
    Input["A workspace and a search question"] --> Work["Select files and match patterns"]
    Work --> Output["Relevant locations to investigate"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { searchCommands } from "@poe-platform/safe-bash";

shell.use(searchCommands());
```

Then run a command through `shell.exec()`:

```sh
rg TODO /work
```

The supplied filesystem determines path visibility. Pattern execution and file traversal have separate limits.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [rg](../../../../safe-bash-command-rg/README.md)
