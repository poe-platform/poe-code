# stdbuf

Keep scripts that use stdbuf syntax working with Safe Bash command streams. Validate buffering options and forward arguments, streams, and exit status to another virtual command.

```mermaid
flowchart LR
    Input["Buffering flags and command"] --> Command["stdbuf"]
    Command --> Output["Child command output and status"]
```

| Task                      | Command                           |
| ------------------------- | --------------------------------- |
| Request line buffering    | `stdbuf -oL printf "hello\n"`     |
| Request unbuffered output | `stdbuf -o0 -e0 printf "hello\n"` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { stdbufCommands } from "@poe-platform/safe-bash/commands/stdbuf";

shell.use(stdbufCommands());
const result = await shell.exec('stdbuf -oL printf "hello\\n"');
console.log(result.stdout);
```

The example also needs `printf` registered in the shell.

## Behavior and limits

Buffering settings are validated but do not change virtual stream buffering. Invalid options return status 125. Register the child command as well; `limits.maxArgumentBytes` bounds stdbuf’s own argument processing.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
