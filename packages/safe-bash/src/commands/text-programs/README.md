# Text programs

Clean up text or extract fields where the data already lives. sed scripts and awk programs let a shell workflow express repeated substitutions and record processing, avoiding a custom application tool for each small transformation.

```mermaid
flowchart LR
    Input["Text needing cleanup or field extraction"] --> Work["Apply a sed script or awk program"]
    Work --> Output["Transformed records in the same pipeline"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { textProgramCommands } from "@poe-platform/safe-bash";

shell.use(textProgramCommands());
```

Then run a command through `shell.exec()`:

```sh
printf 'one\ntwo\n' | sed 's/one/ONE/'
```

Programs are parsed before execution. Supported language features and per-command resource limits are documented by the owning packages.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [sed](../../../../safe-bash-command-sed/README.md)
- [awk](../../../../safe-bash-command-awk/README.md)
