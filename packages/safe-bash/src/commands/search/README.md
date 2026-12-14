# Recursive search

Search text across a virtual workspace with rg-style patterns, file selection, and result formatting.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Recursive search"]
    Work --> Output["Streams or virtual files"]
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
