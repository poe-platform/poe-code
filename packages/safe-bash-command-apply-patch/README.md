# apply_patch

Let an agent describe the few lines it wants to change instead of sending a replacement for every file. `apply_patch` applies those contextual edits to the virtual workspace, making focused code fixes and document updates practical in a shell workflow.

One patch can add, update, rename, or delete files. Repeated paths apply in patch order, and renames can replace existing files. Success summaries list additions, modifications, then deletions; renames report the destination path, matching independently executed Codex 0.177.4. Invalid patch syntax returns exit status 1. Unchanged context retains its bytes, so the result can be reviewed as the intended edit rather than a regenerated document. UTF-8 text can contain NUL bytes; paths cannot.

```mermaid
flowchart LR
    Input["Agent proposes a contextual edit"] --> Action["Match context and apply file operations"]
    Action --> Result["Review the changed workspace files"]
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

Use the complete `*** Begin Patch` / `*** End Patch` envelope. Padded patch markers and directive endings are accepted, as are literal `<<EOF`, `<<'EOF'`, and `<<"EOF"` wrappers. One nonempty `*** Environment ID:` preamble is accepted as metadata; operations always use the caller's virtual filesystem. Update context and added text retain their whitespace. Context matching tries exact lines before whitespace and Unicode-punctuation normalization; unchanged context keeps its bytes. Whitespace fallback follows Unicode White_Space, including U+0085 NEXT LINE while preserving U+FEFF BOM characters. Updates recognize LF, CRLF, and bare CR; inserted lines use the first existing line-ending style (LF for files without one), and an unterminated final line receives that ending. Hunks containing only `+` lines append at the end of the file, even with a named `@@` anchor; include a context line to insert at that location. `*** End of File` constrains the preceding hunk; blank separators and further `@@` hunks may follow it. Limits cover patch size, files, hunks, target reads, staged bytes, and work.

Publication requires retained reads and confined atomic filesystem mutations. Documents and the success summary share one SafeFS page-cache budget; metadata has a second cache of the same size. Both inherit `defaultStorageCacheBytes` and allocate pages lazily. A memory filesystem still retains spilled data in RAM. File-count metadata and caller-buffered output are additional memory costs; this is not a whole-process memory bound.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
