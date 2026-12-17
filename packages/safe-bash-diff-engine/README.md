# Compare large text through virtual storage

Show what changed between text files without first turning each complete file into a JavaScript string. The diff engine stages input and line indexes in storage you supply, then replays the ranges needed for comparison.

Use it for file review and patch workflows whose working data belongs on virtual storage. Comparison commands share the indexing and replay machinery instead of each implementing their own large-input handling.

```mermaid
flowchart LR
    A["Byte streams"]
    B["Indexed documents in virtual storage"]
    C["Line comparison and range replay"]
    A --> B --> C
```

- Exact byte comparison after a line-hash match.
- Bounded byte and line-index caches.
- Shared cache budgets when comparing many documents.

## Use it

For shell workflows, register [diff](../safe-bash-command-diff/README.md) or [diff3](../safe-bash-command-diff3/README.md):

```sh
diff -u before.txt after.txt
```

Internal consumers use `IndexedDocument` from `safe-bash-diff-engine/document` and can supply `budget.documentCache` to share a `PagedStorageCache`. `load(source)` indexes LF-delimited lines; `load(source, "universal")` also recognizes bare CR and CRLF while retaining the original bytes.

## Behavior and limits

Retained regular-file reads require a revision token and backend support for exact revision guards. Inputs without these guarantees fail before reading bytes; changes during reading fail before comparison output. Inode and size alone cannot establish a coherent byte snapshot.

Range replay emits blocks of at most 16 KiB, including long lines. Storage uses the injected filesystem under `TMPDIR` or the working directory. Call `close()` on each indexed document on every outcome. A memory filesystem keeps spilled data in RAM; use an external backend for large files.

Unspecified page capacities inherit SafeFS’s `defaultStorageCacheBytes`. Without a shared cache, each document owns two storage caches plus comparison payloads, line records, and working buffers. A shared `PagedStorageCache` caps aggregate page payload across documents; it is not a process memory cap.

See [command I/O](../safe-bash-io-engine/README.md) for shared storage.
