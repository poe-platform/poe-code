# strings

Get a first clue about a binary file without writing a decoder. `strings` extracts printable runs, which can reveal embedded labels, messages, or identifiers worth investigating.

Use it to narrow a search in an unknown payload before choosing a format-specific inspection tool.

```mermaid
flowchart LR
    Need["Binary payload needing investigation"] --> Action["strings: extract printable runs"]
    Action --> Result["Labels and messages that offer clues"]
```

| Task                           | Command                  |
| ------------------------------ | ------------------------ |
| Inspect a binary               | `strings data.bin`       |
| Inspect loaded object sections | `strings -d app.exe`      |
| Require longer strings         | `strings -n 8 data.bin`   |
| Read arguments from a file      | `strings @arguments.txt` |
| Show options or version        | `strings --help` / `strings --version` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { stringsCommands } from "@poe-platform/safe-bash/commands/strings";

shell.use(stringsCommands());
const result = await shell.exec("strings data.bin");
console.log(result.stdout);
```

## Behavior and limits

Reads use the shell filesystem and byte streams. Minimum-length filtering selects printable runs. Once a run reaches its minimum length, output streams without waiting for its terminator or EOF; the separator follows when the run ends. Long runs use bounded output buffers, while configured record limits still count the complete rendered run. `-n` / `--bytes` accepts decimal, octal (`010` = 8), or hexadecimal (`0x10` = 16) lengths from 1 through 4294967294. With `-d`, ELF, PE executables and COFF objects (including x86-64 bigobj) select loaded data sections and skip debug payload. Seekable, revision-checked files read only metadata and selected sections; other named inputs are read sequentially before section selection. Unrecognized, malformed or target-mismatched objects fall back to scanning all bytes. A lone `-` switches subsequent file operands to full-file scanning: `strings -d first.elf - second.elf` scans allocated sections in the first file and all bytes in the second. Input limits count bytes actually read, including metadata; offsets still refer to the original file.

`-T` / `--target` accepts `elf64-x86-64`, `elf32-i386`, `elf32-x86-64`, `elf32-iamcu`, the generic `elf32-little`, `elf32-big`, `elf64-little`, `elf64-big` targets, `pe-i386`, `pe-x86-64`, `pei-i386`, `pei-x86-64`, `pe-bigobj-x86-64`, and `binary` (all bytes). GNU BFD target availability varies by build; formats outside this list are not decoded.

`-h`, `-H`, and `--help` print supported options; `-v`, `-V`, and `--version` identify the Safe Bash implementation. These exit without scanning input. `@FILE` expands whitespace-separated arguments from the shell filesystem, including nested response files, single/double quotes and backslash escapes. Unreadable response files remain literal operands. Expansion uses the argument-byte, input-byte, file-count and step limits, with at most 2,000 response-file attempts; scanning retains its own input/file budgets.

`-U locale` preserves UTF-8 sequences in the byte output; it does not transcode using host locale settings. `-U escape` prints Unicode escapes, and `-U highlight` colors those escapes red on white only when the command host identifies stdout as a terminal. Safe Bash captures byte streams, so its captured, piped and redirected output uses plain escapes. Color bytes count toward record and output limits.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
