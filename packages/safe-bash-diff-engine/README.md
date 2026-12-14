# Compare large text through virtual storage

Build line-oriented comparisons without collecting every file into one JavaScript string. The shared diff engine stages input and line indexes in caller-supplied storage, then replays only the ranges a comparison needs.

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

Internal consumers use `IndexedDocument` from `safe-bash-diff-engine/document` and can supply `budget.documentCache` to share a `PagedStorageCache`.

## Behavior and limits

Range replay emits blocks of at most 16 KiB, including long lines. Storage uses the injected filesystem under `TMPDIR` or the working directory. Call `close()` on each indexed document on every outcome. A memory filesystem keeps spilled data in RAM; use an external backend for large files.

Unspecified page capacities inherit SafeFS’s `defaultStorageCacheBytes`. Without a shared cache, each document owns two storage caches plus comparison payloads, line records, and working buffers. A shared `PagedStorageCache` caps aggregate page payload across documents; it is not a process memory cap.

See [command I/O](../safe-bash-io-engine/README.md) for shared storage.
