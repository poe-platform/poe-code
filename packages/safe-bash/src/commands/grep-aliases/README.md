# Grep aliases

Use familiar search spellings for extended patterns, fixed strings, and recursive matching.

```mermaid
flowchart LR
    Input["Virtual files or stdin"] --> Work["Grep aliases"]
    Work --> Output["Streams or virtual files"]
```

## Register the family

With an existing `Shell` instance:

```ts
import { grepAliasCommands } from "@poe-platform/safe-bash/commands/grep-aliases";

shell.use(grepAliasCommands());
```

Then run a command through `shell.exec()`:

```sh
fgrep TODO /work/notes.txt
```

The aliases map to grep with -E, -F, and -r respectively. They share the underlying search limits and matching semantics.

Register a family once. If a broader plugin already installed these names, use its configuration or explicitly choose replacement rather than registering duplicates.

## Command guides

- [egrep](../../../../safe-bash-command-egrep/README.md)
- [fgrep](../../../../safe-bash-command-fgrep/README.md)
- [rgrep](../../../../safe-bash-command-rgrep/README.md)
