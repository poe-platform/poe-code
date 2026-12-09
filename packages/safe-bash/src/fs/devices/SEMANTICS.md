# Opt-in virtual character devices

`createDeviceFuseFileSystem()` returns a native `FuseFileSystem` with `/null`, `/zero`,
`/random`, and `/urandom` under its root. It shares the safe-fs native device core.
It creates no host files, native processes, environment settings, or pathname API.
Mount the returned filesystem explicitly at `/dev`:

```ts
import {createDeviceFuseFileSystem} from "@poe-platform/safe-bash/devices";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createMountFuseFileSystem} from "@poe-code/safe-fs/runtime-core";

const fs = createMountFuseFileSystem([
  {path: "/", core: createMemoryFuseFileSystem(), readOnly: false},
  {path: "/dev", core: createDeviceFuseFileSystem(), readOnly: false},
]);
```

Pass `fs` to `new Shell({fs})` and register the desired commands. The shared native
factory also accepts a backing filesystem to overlay `/dev` onto its existing
namespace; the standalone form needs no backing filesystem.

## Native I/O

Lookup returns opaque inode identities. Each successful `open` returns an opaque
handle and requires `special: "character"` for device access. File sizes and read
positions are bigint values. `read(ino, fh, offset, length)` returns owned bytes,
with a maximum of 65,536 bytes per request. Callers repeat reads when they need
more data. There is no implicit cursor, hidden pathname reopen, or whole-file read.

| Entry | Read | Write and append |
| --- | --- | --- |
| `/null` | Immediate EOF | Discard bytes |
| `/zero` | Zero bytes | Discard bytes |
| `/random` | Web Crypto bytes | Discard bytes |
| `/urandom` | Web Crypto bytes | `EPERM`, including explicit empty writes |

The write behavior preserves the existing fixed GNU-on-Darwin profile. Random
writes never reseed Web Crypto. Nonempty random reads use
`globalThis.crypto.getRandomValues`; unavailable Web Crypto gives `ENOTSUP`, and
provider failures give `EIO` retaining the cause. Zero-length reads use no entropy.
There is no weak-randomness or native-device fallback.

Reads yield periodically so timer cancellation can run. Operations preserve exact
cancellation reasons, including falsey values. Cancellation raised by the entropy
provider takes precedence over a simultaneous provider failure. Reads do not
prefetch and never modify previously returned chunks.

## Authority and lifetime

The namespace is fixed: creation, removal, links, rename, and publication are not
advertised. Metadata identifies character nodes, not zero-length regular files.
Read and write access are checked for every handle, including zero-length I/O.
Read-only mount admission cannot be bypassed through another mount's handle.

Lookup references are released with `forget`, file handles with `release`, and
directory handles with `releasedir`. Retained handles remain usable after the
lookup reference is forgotten. Releasing one handle leaves others open. Destroy
retires all remaining handles; operations after destruction reject with `EBADF`.

## Verification

The device tests exercise the native API, shell redirections, independent handles,
secure entropy, cancellation, mounted read-only admission, and fixed namespace
behavior. `native-reference.json` retains the frozen Darwin receipts and their
source hashes. The native-reference suite verifies their provenance and compares
metadata, byte counts, zero-byte access errors, writes, and malformed paths with
the native API. Historical implicit cursor observations are not attributed to the
positioned native interface.
