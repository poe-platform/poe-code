# sed

Transform text streams and virtual files with sed programs. Replace text, select records, rearrange lines, or edit files in place with optional backups.

```mermaid
flowchart LR
    Input["Text and sed program"] --> Command["sed"]
    Command --> Output["Transformed text or files"]
```

| Task                 | Command                                  |
| -------------------- | ---------------------------------------- |
| Replace a word       | `sed 's/draft/final/g' notes.txt`        |
| Print selected lines | `sed -n '1,10p' notes.txt`               |
| Edit with a backup   | `sed -i.bak 's/draft/final/g' notes.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { sedCommands } from "@poe-platform/safe-bash/commands/sed";

shell.use(sedCommands());
const result = await shell.exec("sed 's/draft/final/g' notes.txt");
console.log(result.stdout);
```

## Behavior and limits

UTF-8 locales match characters; C/POSIX locales retain byte matching. In-place edits replace the named file and keep other hard links on the original content. Set finite quotas for large or untrusted programs and input.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
