# Virtual command I/O

Give shell commands a shared way to read files, write streams, stage large working sets, and report errors. Safe Bash’s I/O engine works with the filesystem and cancellation signal supplied by the host.

```mermaid
flowchart LR
    A["Command arguments and byte streams"]
    B["Retained filesystem handles and budgets"]
    C["Output streams or virtual files"]
    A --> B --> C
```

| Need                            | Shared support                                        |
| ------------------------------- | ----------------------------------------------------- |
| Read and copy files             | Retained inode handles and bounded transfers          |
| Store large intermediate values | `PagedStorage`                                        |
| Index sparse integer keys       | `IntegerTable`                                        |
| Follow shell conventions        | Path, argument, byte-encoding, and diagnostic helpers |

## Use it

Applications use these facilities through [Safe Bash commands](../safe-bash/README.md). Internal command packages import the specific helpers they need; `safe-bash-io-engine/storage` exposes paged storage and integer indexes.

## Behavior and limits

Spilled pages use anonymous retained read/write handles and disappear when those handles retire. A bounded cache does not make a memory filesystem external storage: its payload still occupies RAM. Choose a suitable external backend for large Worker workloads.

Small archive scratch runs share a bounded memory pool and spill to anonymous SafeFS files when they outgrow it. The pool observes chunk, buffered-file, and input-memory settings, avoiding temporary-file I/O for small archive metadata.

See [SafeFS](../safe-fs/README.md) for filesystem adapters and [contracts](../safe-bash-contracts/README.md) for streams.
