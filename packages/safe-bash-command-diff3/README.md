# diff3

Compare two edited versions against their common base. Produce a three-way difference report or merged text with conflict markers for review.

```mermaid
flowchart LR
    Input["Left, base and right files"] --> Command["diff3"]
    Command --> Output["Report or merged text"]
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

CLI operand order is left, base, right. `-m` writes a merge; conflicts are surfaced for the caller to resolve. Binary bytes and line endings remain intact. The SDK also exposes `analyzeDiff3`, `compareDiff3`, and `createDiff3Engine` for explicit byte inputs or streamed chunks. File, line, byte, work, and output limits apply to the selected operation; errors and cancellation remain distinct from ordinary content differences.

For nonempty VFS processing, `retainedBytes` must admit the fixed reserve of `9 * defaultStorageCacheBytes + 1 MiB`, plus invocation metadata. Smaller quotas reject processing rather than shrink the caches. This is resource admission, not a whole-process memory guarantee.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
