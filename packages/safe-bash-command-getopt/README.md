# getopt

Normalize short and long command-line options for a shell script. Parse arguments into a quoted representation that the script can consume consistently.

```mermaid
flowchart LR
    Input["Option specification and arguments"] --> Command["getopt"]
    Command --> Output["Normalized arguments"]
```

| Task                | Use                                         |
| ------------------- | ------------------------------------------- |
| Parse short flags   | `getopt -o ab: -- -a -b value`              |
| Parse a long option | `getopt -o '' --long name: -- --name Alice` |
| Stop at operands    | `getopt -o +a -- -a file`                   |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { getoptCommands } from "@poe-platform/safe-bash/commands/getopt";

shell.use(getoptCommands());
const result = await shell.exec("getopt -o ab: -- -a -b value");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Specify short options with `-o` and long options with `--long`; a trailing colon means a required value. `--` separates the parser's own flags from the arguments being parsed. The command normalizes arguments but does not execute them. Argument and output limits are available through typed command options.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
