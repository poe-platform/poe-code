# Mounted filesystems

Compose multiple filesystem providers into one virtual tree. Route different paths to memory, remote storage, or read-only views.

```mermaid
flowchart LR
    Input["Mount routes"] --> Work["SafeFS adapter"]
    Work --> Output["Selected backing provider"]
```

`createMountFuseFileSystem` composes native cores with explicit routes:

```ts
import { createMemoryFuseFileSystem, createMountFuseFileSystem } from "@poe-platform/safe-fs/core";

const root = createMemoryFuseFileSystem();
const files = createMemoryFuseFileSystem();
const mounted = createMountFuseFileSystem([
  { path: "/", core: root, readOnly: false },
  { path: "/files", core: files, readOnly: false }
]);
```

Pass `mounted` directly to `Shell`. Routes retain their own policy and namespace
boundaries. The shared traversal resolves symlinks component by component and
qualifies inode and handle tokens through the mount view. Destroy the mount view
when finished, then destroy backing cores when their owner no longer needs them.

See the [SafeFS guide](../../../../safe-fs/README.md) for configuration and the
[native contract](../../../../safe-fs/src/contracts/filesystem.md) for retained
authority, cancellation, directory cookies, identity comparison, and cleanup.
