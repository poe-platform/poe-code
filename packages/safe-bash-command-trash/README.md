# trash

Clear unwanted files while keeping a way to recover them. `trash` moves entries into the filesystem provider’s trash and exposes listing and restoration, which is useful when an agent is tidying a workspace and the user may need an item back.

`trash` is an alias for `trash-put`, with the same options and limits. Recovery depends on the provider’s trash support and the saved entries it retains. A failed `trash-put` operand reports an error and processing continues with the remaining files; the command exits with status `74` if any unsuppressed operand I/O failure occurs. Invalid options or missing operands return status `2`. Use `trash-put -i` or `--interactive` to confirm each file on stdin before moving it, `trash-put -f` to ignore missing files, `-v` to report successful operations, and `--` before filenames beginning with a dash. All commands support `--help` and `--version` without accessing the trash.

```mermaid
flowchart LR
    Need["Files selected during workspace cleanup"] --> Action["trash: move to provider recovery storage"]
    Action --> Result["A cleaner workspace with restoreable entries"]
```

| Task                  | Command               |
| --------------------- | --------------------- |
| Move a file to trash  | `trash draft.txt` or `trash-put draft.txt` |
| List saved items      | `trash-list`          |
| Restore a saved item | `trash-restore ITEM`  |
| Choose files to restore | `trash-restore` |
| Find deleted paths | `trash-restore ./draft.txt` |
| Sort candidates by path | `trash-restore --sort=path ./folder` |

## Use in Safe Bash

Add the plugin to an existing shell. File operands refer to files already present in that shell’s filesystem:

```ts
import { trashCommands } from "@poe-platform/safe-bash/commands/trash";

shell.use(trashCommands());
const result = await shell.exec("trash draft.txt");
console.log(result.stdout);
```

## Behavior and limits

Item and byte quotas are unset by default. Supply `limits.maxItems` or `limits.maxOutputBytes` to enforce finite caller limits; `Infinity` leaves a quota unbounded.

`trash-put` requires at least one file, even with `-f`. Interactive prompts go to stdout before reading one line per file. Answer `y` or `yes` (case insensitive) to confirm; other answers, a blank line, or end of input leave the file untouched and succeed. Arguments are validated before any prompt or mutation. Prompts share the output byte limit and each answer is bounded by the same limit. Missing operands and invalid or ambiguous options exit with status 2 without accessing the backend. Unsuppressed operand I/O failures exit with status 74.

`-d`/`--directory` and `-r`/`-R`/`--recursive` are accepted as `rm` compatibility no-ops. Files and directories still go through the provider’s atomic trash operation; these flags do not enable recursive deletion.

`trash-list` prints one `YYYY-MM-DD HH:MM:SS /original/path` line per entry, preserving the recorded local time. Replace `ITEM` with a saved item ID supplied by the filesystem provider or backend; listing output does not include internal IDs. With no operand, restore lists candidates from the current directory and its descendants. Use `./name` or an absolute path to match a deleted file or directory subtree. Bare names retain the direct opaque-ID interface. Candidates sort by deletion date by default; `--sort=path` sorts by path then date and `--sort=none` preserves backend order. Enter zero-based indexes separated by commas, inclusive ranges such as `0,2-4`, or a blank line to cancel. Piped selection input works too. The entire selection is validated before restoring; configured item, output and selection-input limits remain enforced.

```mermaid
flowchart LR
    Path["Current directory or supplied path"] --> Candidates["Filter and sort saved entries"]
    Candidates --> Selection["Read indexes or ranges from stdin"]
    Selection --> Restore["Restore selected opaque IDs atomically"]
```

Restoration never overwrites an existing destination. `--overwrite` and restore-specific `--trash-dir` are unsupported because the backend does not grant those capabilities. The filesystem must implement trash operations or the host must provide a backend. Unsupported providers fail without deleting data. `--trash-dir=DIR` passes an absolute directory to the supplied backend as the optional third argument to `put(path, context, trashDirectory)` or second argument to `list(context, trashDirectory)`. The backend must honor that directory or reject it. Repeat the option with `trash-list` to list multiple directories; `trash-put` uses the last directory. The default filesystem capability cannot select a trash directory and rejects this option before any operation. Ordinary `rm` is unchanged; this package does not install a purge or retention policy.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command registration.
