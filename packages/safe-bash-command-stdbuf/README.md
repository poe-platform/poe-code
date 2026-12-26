# stdbuf

Keep an existing command line usable when it includes `stdbuf`. This compatibility command validates the buffering arguments and invokes the selected virtual command with its arguments, streams, and exit status preserved.

It helps reuse scripts written around that syntax; it does not change the virtual streams’ buffering behavior.

```mermaid
flowchart LR
    Need["Script containing stdbuf options"] --> Action["Validate options and invoke the child"]
    Action --> Result["Child output and status in the same workflow"]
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

Buffering settings are validated but do not change virtual stream buffering. `--help` explains buffering modes, size suffixes, and exit statuses; `--version` reports the command package version. Invalid options return status 125. Launch failures report `stdbuf: failed to run command` and retain status 126 (cannot execute) or 127 (not found); commands that run keep their own output and status. Register the child command as well; `limits.maxArgumentBytes` bounds stdbuf’s own argument processing.

Invalid mode diagnostics use GNU byte escaping in C/POSIX locales (the default), so non-ASCII bytes appear as octal escapes. Locale selection uses the first nonempty `LC_ALL`, `LC_CTYPE`, or `LANG`. UTF-8 locales retain Unicode mode text with ASCII quotation marks. Invalid short options always display the complete Unicode character. Invalid modes return 125 without invoking the child.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
