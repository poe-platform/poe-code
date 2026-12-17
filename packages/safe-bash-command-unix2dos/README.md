# unix2dos

Prepare a text export for a consumer that requires CRLF line endings. `unix2dos` converts Unix-style records into that representation, so an otherwise valid file does not need a manual save step before the recipient can use it.

Use it at the boundary of a workflow that generates text with LF endings.

```mermaid
flowchart LR
    Need["Text export with LF line endings"] --> Action["unix2dos: convert record endings"]
    Action --> Result["CRLF text for the recipient"]
```

| Task             | Command                             |
| ---------------- | ----------------------------------- |
| Convert a file   | `unix2dos notes.txt`                |
| Write a new file | `unix2dos -n notes.txt windows.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { unix2dosCommands } from "@poe-platform/safe-bash/commands/unix2dos";

shell.use(unix2dosCommands());
const result = await shell.exec("unix2dos notes.txt");
console.log(result.stdout);
```

## Behavior and limits

Use `-iso` or `-c iso` to convert Latin-1 to CP437, or select `-1252`, `-437`, `-850`, `-860`, `-863`, or `-865`. Unmappable characters become dots.

UTF-16 input converts to the encoding selected by `LC_ALL`, `LC_CTYPE`, or `LANG`, including UTF-8 and legacy encodings such as `en_US.ISO-8859-1`. Use `-u` to retain UTF-16 and `-r` to remove the BOM. Characters that cannot be represented in the target encoding fail conversion without replacing files.

The command uses the shared line-ending engine and supplied filesystem. Review encoding and binary-input behavior before converting mixed-content files.

`-n` keeps the input and writes a separate file; `-k` preserves its date. The default safe mode skips binary-looking input. BOM and UTF-16 behavior can be selected explicitly; unsupported native flags fail rather than being silently accepted.

Symbolic links are skipped by default (`-S`). Use `-F`/`--follow-symlink` to convert the target, or `-R`/`--replace-symlink` to replace the link with a converted file while preserving its target. Paths through symlinked directories are supported.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
