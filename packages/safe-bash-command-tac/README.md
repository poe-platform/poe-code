# tac

Start reviewing a log at its newest records. `tac` reverses record order while leaving the text inside each record intact, so a pipeline can inspect recent entries without manually walking backward through the file.

Use it for logs and append-only reports whose newest information sits at the end.

```mermaid
flowchart LR
    Need["Log with newest records at the end"] --> Action["tac: reverse record order"]
    Action --> Result["Recent entries first for review"]
```

| Task                   | Command                  |
| ---------------------- | ------------------------ |
| Reverse line order     | `tac log.txt`            |
| Use a custom separator | `tac -s ':' records.txt` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { tacCommands } from "@poe-platform/safe-bash/commands/tac";

shell.use(tacCommands());
const result = await shell.exec("tac log.txt");
console.log(result.stdout);
```

## Behavior and limits

For named regular files with a stable, seekable snapshot, literal separators are scanned backward in bounded windows. Pipelines such as `tac log.txt | head -n 1` can stop after reading the final records; longer records require more windows. Stdin, regex separators, and filesystems without snapshot support use a bounded page cache and spill larger inputs to anonymous files in the supplied filesystem (`TMPDIR`, or the working directory). Regex symbol indexes and long fallback records are paged too. Spilled input needs a filesystem with anonymous-file and write support; use an external backing provider for workloads larger than RAM. Temporary storage is released on success, errors, and cancellation.

Input limits still admit the whole named file before output, and record, output, chunk, and work limits remain enforced.

Literal or regex separators are supported. An empty literal separator means NUL; an empty regex separator is rejected. Regex character decoding follows `LC_ALL`, `LC_CTYPE`, then `LANG`; collation follows `LC_ALL`, `LC_COLLATE`, then `LANG`. UTF-8 language locales use the runtime’s `Intl.Collator` for ranges and single-character equivalence classes, so `[a-z]` and `[[=e=]]` can match `é` in `en_US.UTF-8`. C/POSIX and C.UTF-8 keep code-point ordering; GNU’s rejection of multibyte range endpoints remains in UTF-8 character mode with C collation.

Locale support is portable rather than a copy of host glibc locale data: decoding supports UTF-8 and byte mode, word classification uses fixed Unicode 12.1 tables, and collating symbols must name one character. Legacy multibyte encodings and multi-character collating symbols are not supported. Literal separators always compare raw bytes.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
