# diff3

Reconcile two edits that started from the same document. `diff3` uses the shared base to produce a three-way report or merged text, so a workflow can bring independent changes together and identify conflicts that still need a decision.

This is useful when an agent's edited copy must be compared with changes made elsewhere during its run.

```mermaid
flowchart LR
    Input["Two edited copies and their common base"] --> Action["Compare each edit against the base"]
    Action --> Result["Merged text with conflicts to resolve"]
```

| Task                        | Use                                                     |
| --------------------------- | ------------------------------------------------------- |
| Compare three files         | `diff3 /left /base /right`                              |
| Merge with conflict markers | `diff3 -m /left /base /right`                           |
| Label merge inputs          | `diff3 -m -L ours -L base -L theirs /left /base /right` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { diff3Commands } from "@poe-platform/safe-bash/commands/diff3";

shell.use(diff3Commands());
const result = await shell.exec("diff3 /left /base /right");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

CLI operand order is left, base, right. `-m` writes a merge; conflicts are surfaced for the caller to resolve. Flagged `-A` and `-E` ed scripts and merges return status `1` when they emit conflict markers, and `0` otherwise. Binary bytes and line endings remain intact. The SDK also exposes `analyzeDiff3`, `compareDiff3`, and `createDiff3Engine` for explicit byte inputs or streamed chunks. File, line, byte, work, and output limits apply to the selected operation; errors and cancellation remain distinct from ordinary content differences.

Following GNU diffutils 3.12, `-X` and `-x` select overlapping changes without conflict markers; `-mX` merges those changes with status 0. Labels (`-L`) require a flagging mode (`-A`, `-E`, or plain `-m`).

For nonempty VFS processing, `retainedBytes` must admit the fixed reserve of `9 * defaultStorageCacheBytes + 1 MiB`, plus invocation metadata. Smaller quotas reject processing rather than shrink the caches. This is resource admission, not a whole-process memory guarantee. A supplied `memoryBudget` also admits both comparison buffers before reading and holds their reservation through comparison, releasing it on success, failure, or cancellation. Storage reads may need additional transient allowance.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
