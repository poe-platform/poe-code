# Portable command I/O

Shared virtual-filesystem I/O, argument parsing, byte encoding, diagnostics, and stream helpers for Safe Bash command packages. Commands use the supplied filesystem and cancellation signal. File inputs and copies use retained inode handles with bounded reads and writes. For large Worker files, inject an external payload store; a Memory filesystem stores the files themselves in isolate RAM.

`PagedStorage` (from `safe-bash-io-engine/storage`) provides a bounded page cache
with anonymous retained read/write handles on the supplied inode filesystem.
Spilled files have no directory entries and are retired with their handles. `IntegerTable` adds a bounded-cache index for sparse 64-bit keys.

Small archive scratch runs share an in-memory pool capped by the configured chunk
size, buffered-file limit, and half the input-memory limit. Runs that outgrow the
pool spill to anonymous SafeFS files with revision-checked reads. This avoids
temporary-file I/O for small ZIP payloads and metadata on remote filesystems.
