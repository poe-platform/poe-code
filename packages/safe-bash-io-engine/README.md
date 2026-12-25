# Virtual command I/O

Spend a command's implementation on its transformation, with file and stream handling supplied by a shared I/O layer. This engine reads virtual files, writes streams, stages working data, and reports errors using the host's filesystem and cancellation signal.

Use it when multiple commands need the same input and output lifecycle. Reusing the helpers keeps cancellation and cleanup behavior aligned as those commands grow.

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

String output reserves its exact UTF-8 byte length before encoding and releases that working storage after the write completes, fails, or is cancelled. Existing byte arrays retain their caller-owned accounting; sinks account for any storage they retain.

`lines(source, separator, admit, checkSize)` checks each growing record with `checkSize` before retaining or finalizing its bytes. Use it for caller line-size limits; `admit` remains a once-per-completed-record callback for accounting. Neither callback counts the separator.

Directory listings reserve shared memory before retaining names and entries, and before allocating sort storage. Callers own returned listings with `using` so memory stays reserved until the last use and is released on errors and early returns. Entry-count limits remain independent.

Directory readers check the command’s execution budget before opening a directory, while collecting and decoding entries, and during ordering. Large listings yield during collection and sorting so cancellation can interrupt the work; byte names and text names keep their respective ordering rules.

Spilled pages use anonymous retained read/write handles and disappear when those handles retire. A bounded cache does not make a memory filesystem external storage: its payload still occupies RAM. Choose a suitable external backend for large Worker workloads.

Small archive scratch runs share a bounded memory pool and spill to anonymous SafeFS files when they outgrow it. The pool observes chunk, buffered-file, and input-memory settings, avoiding temporary-file I/O for small archive metadata. Immutable metadata runs retain a sparse index of at most 256 key prefixes, each at most 64 UTF-16 code units, plus the final prefix. Searches narrow the staged range using that index; merges copy encoded payloads without decoding their values. Exact matches still read staged records, and index-only misses still observe cancellation and scratch-factory closure.

See [SafeFS](../safe-fs/README.md) for filesystem adapters and [contracts](../safe-bash-contracts/README.md) for streams.
