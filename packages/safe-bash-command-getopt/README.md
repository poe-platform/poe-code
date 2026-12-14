# getopt

Give a shell script consistent option handling without writing a custom parser for every flag. `getopt` turns supported short and long arguments into a normalized, quoted representation, so the script can concentrate on what each option means.

Declare which options require values and where operands begin to make the input contract explicit.

```mermaid
flowchart LR
    Input["User arguments and a declared option set"] --> Action["Parse and normalize flags and values"]
    Action --> Result["Arguments the script can consume consistently"]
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
