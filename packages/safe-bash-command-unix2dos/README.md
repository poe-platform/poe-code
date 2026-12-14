# unix2dos

Convert Unix line endings into DOS/Windows CRLF endings. Prepare text files for consumers that require Windows-style records.

```mermaid
flowchart LR
    Input["LF text"] --> Command["unix2dos"]
    Command --> Output["CRLF text"]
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

The command uses the shared line-ending engine and supplied filesystem. Review encoding and binary-input behavior before converting mixed-content files.

`-n` keeps the input and writes a separate file; `-k` preserves its date. The default safe mode skips binary-looking input. BOM and UTF-16 behavior can be selected explicitly; unsupported native flags fail rather than being silently accepted.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
