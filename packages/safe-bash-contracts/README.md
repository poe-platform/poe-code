# Safe Bash command contracts

Make a custom command work with the rest of a Safe Bash session. These shared interfaces connect it to the caller's files, byte streams, cancellation, and cleanup lifecycle instead of making the command invent its own integration protocol.

Use the contracts when writing a plugin or connecting a filesystem provider. They give independently implemented components a common way to register work and describe the capabilities they can actually supply.

```mermaid
flowchart LR
    A["Shell invocation"]
    B["Command context and shared contracts"]
    C["Filesystem operations and byte streams"]
    A --> B --> C
```

| Contract                  | What it carries                                     |
| ------------------------- | --------------------------------------------------- |
| `CommandDefinition`       | Command name and execution handler                  |
| `CommandContext`          | Arguments, environment, filesystem, streams, signal |
| `VirtualShellPlugin`      | Command registration                                |
| `ByteSource` / `ByteSink` | Streaming binary input and output                   |
| Filesystem requirements   | Required methods and alternative operation groups   |

## Use it

Applications use the public contracts exposed by [Safe Bash](../safe-bash/README.md). Internal command packages share `safe-bash-contracts`. Read the [command definitions](src/index.ts) when implementing a handler.

`getEnvironmentValue(context.env, name)` preserves raw shell-value bytes. `setEnvironmentValue(env, name, value)` publishes a value without discarding its byte identity; spreading the environment or assigning a plain string creates text bindings. `shellValueByteSlice(value, start, end)` copies a range of a raw byte value so commands can process large replacements between cancellation checkpoints.

## Behavior and limits

Writes must be awaited, and retained borrowed chunks must be copied. `writeText(sink, text)` streams text longer than 16,384 UTF-16 code units with at most 48 KiB of UTF-8 scratch per write, awaiting each write before encoding more. Small text stays a single write; callers requiring one indivisible byte write can use `writeBytes` with their already-encoded record. Missing filesystem methods are rejected with `ENOTSUP`; present methods do not guarantee permission for every inode or handle. Duplicate commands require explicit replacement, except that a dedicated command wins over a `fallback: true` definition. `context.argv0` can differ from the command used for lookup. Pending pipe observations can be capped with `createBytePipe({ maxObservationWaiters })`; its default is unlimited.

`CommandContext.memoryBudget` optionally supplies shared live allocation admission. Call `reserve(bytes)` before allocating and retire its release callback on success, failure, or cancellation. Forward the same budget through nested commands; this accounts participating allocations, not process RSS.

The output returned by `await openFileOutput(context, path, { flag: "w" })` offers `writeRecords(chunks)` to coalesce an already-buffered group while keeping record boundaries for shell quota admission. Await each group before observing the file; `finish()` drains and closes the retained handle.

See [SafeFS](../safe-fs/README.md) and [command I/O](../safe-bash-io-engine/README.md).
