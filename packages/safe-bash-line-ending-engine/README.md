# Convert line endings

Prepare text files for the platform that will consume them. This engine converts Unix, DOS, and classic Mac newlines for Safe Bash's `dos2unix` and `unix2dos`, avoiding stray carriage returns in downstream text processing.

Encoding detection, binary checks, and staged writes travel with the conversion, so each command does not need to recreate the surrounding file-handling rules.

```mermaid
flowchart LR
    A["Text bytes and encoding"]
    B["Newline conversion"]
    C["Converted virtual file or stream"]
    A --> B --> C
```

- DOS/Unix conversion in both directions.
- Latin-1 conversion with `-iso` (CP437), `-c iso`, or explicit `-1252`, `-437`, `-850`, `-860`, `-863`, and `-865` code pages. Unmappable characters become dots.
- Classic Mac conversion with `-c mac`.
- BOM and UTF-16 detection; output in the locale encoding, including UTF-8, ISO-8859-1, other ISO-8859 encodings, Windows code pages, KOI8, EUC-JP, and GB18030. Unrepresentable characters fail conversion without replacing files.
- Shared file-information and binary-file handling. `--error-binary` returns status 1 for skipped binary files; `--no-error-binary` restores the default status 0. Quiet mode suppresses these errors. Binary standard input remains an error unless quiet or forced.
- `-h`/`--help`, `-V`/`--version`, and `-L`/`--license` print supported options, the Safe Bash engine version, or its license without reading standard input or later file operands.
- Follow symlink targets with `-F`, replace links with `-R`, or leave links untouched with `-S` (the default). Paths through symlinked directories are supported; publication still rejects concurrent path changes.

## Use it

Create the public command definitions with explicit input limits:

```ts
import {
  createDos2unixCommand,
  createUnix2dosCommand
} from "@poe-platform/safe-bash/commands/line-endings";

const commands = [
  createDos2unixCommand({ limits: { maxInputBytes: 1024 * 1024 } }),
  createUnix2dosCommand({ limits: { maxInputBytes: 1024 * 1024 } })
];
```

Register these definitions in your command registry, or use the corresponding command plugins.

## Behavior and limits

The engine uses the supplied virtual filesystem, byte streams, and cancellation signal. Supported encodings, flags, and replacement behavior follow the public commands. It does not invoke native conversion tools. Help describes this virtual profile, and messages remain in English regardless of locale; native translation catalogs and host locale directories are not accessed. Output encoding follows `LC_ALL`, then `LC_CTYPE`, then `LANG`; C/POSIX uses ASCII. Legacy conversion uses portable encoding tables without reading host locale files. Stateful ISO-2022-JP and UTF-16 locale output are unsupported; use `-u` to retain UTF-16 input. The binary-status switches follow dos2unix 7.5.5 and later. Filesystem failures report diagnostics and exit status `2`, preserve unpublished destinations, and allow later files to be processed. Quiet mode (`-q`) suppresses filesystem diagnostics and their error status; cancellation and explicit resource limits remain enforced.

New-file conversion (`-n`) applies the shell’s current umask to the input permissions; direct command calls without a supplied umask use `022`. In-place conversion preserves the input permissions. Atomic publication cannot set user/group ownership: if the input and staging owners differ, conversion refuses to replace the input unless `--allow-chown` permits the ownership change.

Options apply to subsequent operands. The synchronous shortcut defers interleaved options and metadata flags (`-k`, `--keepdate`, `--allow-chown`, `--no-allow-chown`) to the sequential executor before accessing files.

See [dos2unix](../safe-bash-command-dos2unix/README.md) and [unix2dos](../safe-bash-command-unix2dos/README.md).
