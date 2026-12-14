# Grep aliases

Keep familiar search commands in scripts that expect `egrep`, `fgrep`, or recursive grep spellings. These aliases select extended patterns, literal strings, or recursive matching without requiring the caller to rewrite each invocation.

```mermaid
flowchart LR
    Input["Script using a familiar grep alias"] --> Work["Select the corresponding search mode"]
    Work --> Output["Matches without rewriting the invocation"]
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
