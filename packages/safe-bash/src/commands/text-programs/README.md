# Text programs

Transform streams with sed scripts and awk programs inside the virtual shell.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Text programs"]
    Work --> Output["Streams or virtual files"]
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
