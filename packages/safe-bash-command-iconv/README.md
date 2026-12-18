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

Supported families include ASCII, ISO-8859-1 through 11 and 13 through 16, Windows-1251/1252, KOI8-R, GB18030, GBK, Big5, EUC-KR, UTF-7/8/16/32, Shift_JIS, EUC-JP, and ISO-2022-JP. Stateful encodings retain their shifts across input chunks and finish output in the initial state. Encoding names are case-insensitive. Latin-1 also accepts `CP819`, `ISO_8859-1`, `L1`, and `CSISOLATIN1`; Shift_JIS accepts `MS_KANJI`, and EUC-JP accepts `UJIS`. Use `--list` for all supported names. Explicit LE/BE variants do not add or strip a BOM. `LC_ALL`, `LC_CTYPE`, then `LANG` select the default encoding from the locale’s codeset (for example, `en_US.ISO-8859-1`); `C`, `POSIX`, and an unset locale default to ASCII. Locale modifiers such as `@euro` are accepted after an explicit codeset. `//TRANSLIT` handles supported substitutions independently of that codeset, including German umlaut spellings (`ü` → `ue`) in `de` locales. Other locales with supported codesets use the common accent and substitution table. Bare language names without a codeset are unsupported.

Long options accept unambiguous abbreviations, such as `--from=UTF-8` and `--to=LATIN1`. Omitted or empty encoding names (`-f ''`, `--to-code=`) use the selected locale. Ambiguous prefixes such as `--ver` are rejected.

`-c` and target `//IGNORE` discard invalid or unrepresentable input, but discarded input still produces status 1. Target modifiers are case-insensitive and can be combined as `ASCII//IGNORE,TRANSLIT` or `ASCII//IGNORE//TRANSLIT` in either order. An empty suffix (`ASCII//`) leaves conversion unchanged. Conversion writes each input chunk before reading more, preserving complete characters before a later read failure. Split characters and byte-order marks are retained across chunks. Limits bound byte consumption, retained memory, and conversion work. `-o FILE` opens the destination only when converted bytes are ready to write; empty conversions and errors before any output leave existing files unchanged and absent files absent.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
