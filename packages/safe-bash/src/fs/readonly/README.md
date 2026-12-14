# Read-only filesystem

Expose files to readers while refusing mutations through the view. Preserve the backing provider's read handles, streaming, and cancellation behavior.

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
