# iconv

Make a legacy text export readable by the tools that expect UTF-8. `iconv` converts between supported encodings, so a pipeline can normalize received data before searching or parsing it instead of treating misdecoded characters as content errors.

It can also produce the encoding required by a downstream system when preparing an outbound file.

```mermaid
flowchart LR
    Input["Text encoded differently from its destination"] --> Action["Decode the source and encode for the receiver"]
    Action --> Result["Text ready for the next parser or system"]
```

| Task                          | Use                                            |
| ----------------------------- | ---------------------------------------------- |
| Convert Windows text          | `iconv -f CP1252 -t UTF-8 /input.txt`          |
| Produce ASCII transliteration | `iconv -f UTF-8 -t ASCII//TRANSLIT /input.txt` |
| List encoding names           | `iconv --list`                                 |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { iconvCommands } from "@poe-platform/safe-bash/commands/iconv";

shell.use(iconvCommands());
const result = await shell.exec("iconv -f UTF-8 -t UTF-8", {
  stdin: "Hello!\n"
});
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Supported families include ASCII, ISO-8859-1/2/15, Windows-1252, UTF-8/16/32, Shift_JIS, and EUC-JP. Explicit LE/BE variants do not add or strip a BOM. `//TRANSLIT` handles supported substitutions under the selected locale.

`-c` and target `//IGNORE` discard invalid or unrepresentable input, but discarded input still produces status 1. Limits bound byte consumption and conversion work.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
