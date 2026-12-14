# locale

Inspect the language and character-encoding settings of a virtual invocation. Show effective locale categories or query the keywords a text-processing script needs.

```mermaid
flowchart LR
    Input["Virtual locale environment"] --> Command["locale"]
    Command --> Output["Locale values and available names"]
```

| Task                    | Use              |
| ----------------------- | ---------------- |
| Show active categories  | `locale`         |
| List available locales  | `locale -a`      |
| Read character encoding | `locale charmap` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { localeCommands } from "@poe-platform/safe-bash/commands/locale";

shell.use(localeCommands());
const result = await shell.exec("locale");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Values come from the virtual locale profile and invocation environment. `LC_ALL` overrides category settings, which override `LANG`. `-k` includes keyword names and `-c` includes category names. Available names and charmaps describe implemented support rather than the host operating system's installed locale database. Limits default to `Infinity`.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
