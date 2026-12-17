# sed

Apply a repeatable text edit wherever a workflow needs it. `sed` turns substitutions, line selection, and record rearrangement into a compact program, saving an agent from opening and rewriting each file by hand.

Use it in a pipeline to transform incoming text, or edit virtual files in place with optional backups when the result should replace the source.

```mermaid
flowchart LR
    Need["Text needing the same edit repeatedly"] --> Action["sed: apply a text transformation"]
    Action --> Result["Updated stream or edited files"]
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

`--posix` restricts GNU script syntax and uses POSIX end-of-input behavior for `N`. Setting `POSIXLY_CORRECT` also selects that end-of-input behavior while retaining GNU script syntax.

GNU extensions include one-record reads (`R`), first-record writes (`W`), version requirements through `v 4.9`, and multiline regex flags (`M`/`m`). The `e` command and substitution flag execute through the virtual shell and its existing capabilities and quotas. They require a host that supplies virtual command invocation.

UTF-8 locales match characters; C/POSIX locales retain byte matching. In-place edits replace the named file and keep other hard links on the original content. Set finite quotas for large or untrusted programs and input.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
