# locale

Explain the language and encoding settings a virtual text command sees. `locale` is useful when sorting, character handling, or formatted output differs from what a script expected: it shows the effective categories and selected keywords in one place.

The report comes from the invocation's virtual profile and environment, helping you diagnose that workflow rather than the host's installed locales.

```mermaid
flowchart LR
    Input["A text workflow with unexpected locale behavior"] --> Action["Resolve the effective virtual locale settings"]
    Action --> Result["Settings to explain or adjust the result"]
```

| Task                    | Use              |
| ----------------------- | ---------------- |
| Show active categories  | `locale`         |
| List available locales  | `locale -a`      |
| Read character encoding | `locale charmap` |
| Inspect category data | `locale -ck LC_MONETARY` |
| Query paper dimensions | `locale height width` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { localeCommands } from "@poe-platform/safe-bash/commands/locale";

shell.use(localeCommands());
const result = await shell.exec("locale");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Values come from the virtual locale profile and invocation environment. All twelve categories expose the GNU glibc 2.39 C/POSIX data, with C.UTF-8 data for UTF-8 profiles, including monetary fields, time formats, character classes, paper dimensions, and locale identification. `en_US.UTF-8` and `en_US.utf8` supply US numeric and monetary data, including dollar currency and comma grouping. Other configured locale names use the C or C.UTF-8 virtual data; they do not load language-specific host data. Names outside the configured supported list emit GNU-style diagnostics and fall back to C data, retaining valid character and message settings. `LC_ALL` overrides category settings, which override `LANG`. The environment report preserves unset `LANG` and explicitly empty categories, quotes inherited categories, and escapes shell-special characters. `-k` includes keyword names and `-c` includes category names; either option without operands produces no output. Available names and charmaps describe implemented support rather than the host operating system's installed locale database. `-av` labels each entry as a virtual profile and reports its implemented identification data and codeset; it does not claim a host archive or directory. Long options accept unambiguous abbreviations; `--usage` prints a compact synopsis, and `-?`/`-V` work inside short-option groups. Invalid options exit with status `64`; unknown keywords and configured argument-limit failures exit with status `1`. Limits default to `Infinity`. Argument and profile scans and output formatting check the caller’s execution budget in bounded steps, preserving its exact failure reason. Reports stream through bounded staging admitted by the caller’s live-memory budget, including long environment values, configured profile lists, and repeated category queries. Writes await backpressure; cancellation and sink failures release staging, with pending bytes remaining charged until the sink finishes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
