# apply_patch

Turn an agent's structured patch into edits to virtual files. Add, update, rename, and delete files while preserving unchanged context.

```mermaid
flowchart LR
    Input["Patch and virtual files"] --> Command["apply_patch"]
    Command --> Output["Updated files"]
```

| Task          | Patch directive               |
| ------------- | ----------------------------- |
| Add a file    | `*** Add File: /hello.txt`    |
| Update a file | `*** Update File: /hello.txt` |
| Delete a file | `*** Delete File: /hello.txt` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { applyPatchCommands } from "@poe-platform/safe-bash/commands/apply-patch";

shell.use(applyPatchCommands());
const result = await shell.exec(`apply_patch <<'PATCH'
*** Begin Patch
*** Add File: /hello.txt
+hello
*** End Patch
PATCH`);
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

Use the complete `*** Begin Patch` / `*** End Patch` envelope. Context matching tries exact lines before whitespace and Unicode-punctuation normalization; unchanged context keeps its bytes. Limits cover patch size, files, hunks, target reads, staged bytes, and work.

Publication requires retained reads and confined atomic filesystem mutations. Documents and the success summary share one SafeFS page-cache budget; metadata has a second cache of the same size. Both inherit `defaultStorageCacheBytes` and allocate pages lazily. A memory filesystem still retains spilled data in RAM. File-count metadata and caller-buffered output are additional memory costs; this is not a whole-process memory bound.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
