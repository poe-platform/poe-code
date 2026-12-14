# rev

Reverse the characters in each line while keeping line order. Use it as a small text transformation in virtual shell pipelines.

```mermaid
flowchart LR
    Input["Lines of text"] --> Command["rev"]
    Command --> Output["Each line reversed"]
```

| Task           | Command         |
| -------------- | --------------- |
| Reverse a file | `rev notes.txt` |
| Reverse stdin  | `rev`           |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { revCommands } from "@poe-platform/safe-bash/commands/rev";

shell.use(revCommands());
const result = await shell.exec("rev notes.txt");
console.log(result.stdout);
```

## Behavior and limits

UTF-8 characters are reversed by default. Locale precedence is `LC_ALL`, `LC_CTYPE`, then `LANG`; C and POSIX locales reverse raw bytes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
