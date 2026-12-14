# Read-only filesystem

Give a workflow reference files it can inspect without granting writes through that filesystem view. The read-only adapter rejects mutations while preserving the backing provider's reads, streaming, and cancellation.

Use it for inputs a task should consult but not edit. The restriction applies through this view; other access to the backing storage remains the host's responsibility.

```mermaid
flowchart LR
    Input["Backing filesystem"] --> Work["SafeFS adapter"]
    Work --> Output["Read-only view"]
```

## Use with Safe Bash

```ts
import {
  createMemoryFuseFileSystem,
  createReadOnlyFuseFileSystem
} from "@poe-platform/safe-fs/core";

const backing = createMemoryFuseFileSystem();
const fs = createReadOnlyFuseFileSystem(backing);
// Pass fs to Shell. The caller retains ownership of backing.
```

## Behavior and ownership

`createReadOnlyFuseFileSystem(backing)` gives readers a native `FuseFileSystem`
view of an existing filesystem. It preserves retained inode and handle authority,
including scoped budgets and cancellation.

## Mutation policy

Creating, publishing, writing, appending, changing metadata, removing, renaming,
linking, and trash operations reject with `EROFS`. Publication refuses before
acquiring or consuming its byte source. File opens require read access; an
`access` check requesting write permission also rejects with `EROFS`.

## Read delegation and ownership

Lookup, metadata, reads, directory iteration, and symlink inspection delegate to
the backing core. Read handles preserve the provider's seekability and streaming
behavior. Synchronization admission preserves the requested `data` or `all` mode
and rejects unsupported targets before opening a handle.

Destroying the view closes its acquired handles and releases its retained inode
references. The caller still owns the backing filesystem and its lifetime.
Keep that backing reference private when callers should receive only read access.

See the [SafeFS guide](../../../../safe-fs/README.md) for provider setup and ownership.
