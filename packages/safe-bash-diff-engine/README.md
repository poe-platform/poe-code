# safe-bash-diff-engine

Portable shared helpers for Safe Bash. Uses injected filesystem and stream contracts without host filesystem access.

`IndexedDocument` in `safe-bash-diff-engine/document` stages byte sources with
bounded byte and line-index caches. Each store inherits SafeFS's
`defaultStorageCacheBytes` when `pages` is omitted; an explicit `pages` value
remains a count of storage pages. Without a shared cache, the two stores can
retain up to `2 * defaultStorageCacheBytes`, plus 64 KiB of comparison payloads,
768 line records, and working buffers. This is a per-document cache allowance,
not a process memory limit. Line equality checks hashes and then exact
bytes; range replay emits at most 16 KiB per block, including arbitrarily long
lines. Storage spills only through the injected safe-fs under `TMPDIR` or `cwd`.
Call `close()` on every outcome. Memory-backed safe-fs stores spilled data in RAM;
choose an external backend for large workloads.
For many live documents, supply a shared `PagedStorageCache` as
`budget.documentCache`. Byte and index pages share that aggregate budget, and
documents omit their separate line/comparison caches. The aggregate page payload
is bounded by that cache's capacity across all documents; its default also comes
from SafeFS, using the cache's actual page size.
