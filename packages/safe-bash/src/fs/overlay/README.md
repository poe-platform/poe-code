# Copy-on-write filesystem

Give a task a writable layer over a base filesystem. Reads combine both layers while writes and removals affect the overlay view.

```mermaid
flowchart LR
    Input["Upper and lower filesystems"] --> Work["SafeFS adapter"]
    Work --> Output["Merged writable view"]
```

## Use with Safe Bash

```ts
import {
  createMemoryFuseFileSystem,
  createOverlayFuseFileSystem
} from "@poe-platform/safe-fs/core";

const upper = createMemoryFuseFileSystem();
const lower = createMemoryFuseFileSystem();
const fs = createOverlayFuseFileSystem({ upper, lower });
// Pass fs to Shell. Destroy the view before its caller-owned backing cores.
```

## Behavior and ownership

`createOverlayFuseFileSystem({ upper, lower, maxBufferBytes? })` composes two
native FUSE cores. Pass the result directly to `Shell`. Both backends must have
directory roots and distinct storage authority. The caller owns the backing
cores and destroys them after the overlay is finished.

Reads prefer upper; directory streams merge both layers. Whiteouts hide removed
lower entries, and opaque recreated directories keep older lower descendants
hidden. These records are volatile and belong to one overlay instance. Reopening
an upper with a new overlay does not reconstruct those records. No mutation is
delegated to lower.

Lookups and open handles retain the selected backing inode. Path helpers traverse
byte names through the shared FUSE runtime; symlink boundaries and conditional
mutations retain their backend restrictions. Copy-up requires the corresponding
publication and metadata guarantees. Missing authority rejects with `ENOTSUP`;
a prior path check cannot substitute for an atomic guard.

`rmdir` checks the merged view and rejects nonempty directories. Before upper
removal or lower whiteout publication, it checks the selected upper directory's
current `FuseStat.snapshotRmdir` profile. A snapshot-marker provider can leave a
concurrent child visible after successful removal, so an overlay refuses that
profile with `ENOTSUP` instead of hiding the child. The overlay itself does not
advertise snapshot removal. A strict upper can still remove a lower-only entry
without deleting anything from lower, provided the required revision checks are
available.

Keep upper exclusively owned by the overlay and lower unchanged while using it.
These requirements do not turn separate providers into one atomic storage
transaction. Unsupported cross-provider guards are refused before effects.

See the [SafeFS guide](../../../../safe-fs/README.md) and
[native contract](../../../../safe-fs/src/contracts/filesystem.md) for retained
references, streaming, cancellation, publication, and cleanup ownership.
