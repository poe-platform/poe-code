# printf

Build predictable shell output from text, numbers, quoted values, and dates. Format reports and pipeline input with Bash-style conversion specifications.

```mermaid
flowchart LR
    Input["Format and arguments"] --> Command["printf"]
    Command --> Output["Formatted text or bytes"]
```

| Task                     | Command                              |
| ------------------------ | ------------------------------------ |
| Format a decimal value   | `printf '%10s: %.2f\n' total 12.375` |
| Quote a shell value      | `printf '%q\n' 'a b'`                |
| Print hexadecimal floats | `printf '%#.3a\n' 1.5`               |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { printfCommands } from "@poe-platform/safe-bash/commands/printf";

shell.use(printfCommands());
const result = await shell.exec("printf '%10s: %.2f\\n' total 12.375");
console.log(result.stdout);
```

## Behavior and limits

Width defaults to at most 1,000,000 characters; floating precision is capped at 100 digits and other precision at 1,000. `limits.maxWidth` and `limits.maxPrecision` can lower these bounds. Ordinary string precision counts bytes; wide formats count characters in UTF-8 locales.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
