# Atomic filesystem operations over RPC

ZIP publication, extraction, and csplit use the shared `FuseFileSystem`
contract. An RPC adapter must implement the same retained inode, revision,
streaming, and cleanup semantics as an in-process provider. Separate remote
lookups, writes, and renames cannot emulate an atomic conditional operation.

The authoritative types are in [fuse.ts](../src/contracts/fuse.ts). See the
[native filesystem contract](../src/contracts/filesystem.md) and
[conditional publication contract](../src/contracts/conditional-publication.md)
for admission, lifetime, and commit guarantees.

## Required capabilities

| Workload | Required operations and selected-directory guarantees |
| --- | --- |
| Conditional file publication | `publish`, an `atomicPublication` directory, and an observed revision or explicit absence |
| Split ZIP publication | `publishBatch` for all destination files in one transaction; anonymous staging when required by the command |
| Conditional cleanup | `unlink` or `rmdir` with entry and ancestor bindings; `conditionalRemoval` on the selected directory |
| ZIP symlink extraction | `publishSymlink` with the same conditional publication guarantees |
| Directory creation and metadata | `mkdir` and `setattr`, with supported metadata and mutation guards |
| Archive listing or stdout streaming | Retained file reads; atomic publication is unnecessary |

Inspect the selected directory's `FuseStat` and the acquired handle's operation
results. Method presence alone does not establish support for a particular
inode, mount, flag, or metadata field. Mounts and policy wrappers must preserve
or explicitly refuse each guarantee. Unsupported operations fail before effects.

## RPC representation of observations

- `FuseInode`, file and directory handles, and `FuseRevision` are opaque,
  session-qualified authority. Encode them as authenticated server references;
  never reconstruct them from paths or diagnostic inode numbers. Foreign,
  expired, or forged references must not acquire authority.
- Each returned entry owns a lookup reference. `forget` retires that reference;
  `release` and `releasedir` independently retire open handles. Retained handles
  continue to address the acquired inode after rename, unlink, or replacement.
- Preserve bigint offsets, lengths, and nanosecond timestamps exactly. Transport
  encoding must not round them through JavaScript numbers. Diagnostic
  `identityDomain`, `dev`, `ino`, and `changeVersion` cannot replace live authority
  or conditional revision receipts.
- A revision must detect content and explicit metadata changes even when sizes
  and timestamps match. Bind receipts to the correct storage session and
  namespace; never recycle them so a stale observation becomes valid again.
- Authenticate and authorize every operation. A retained token or expected
  revision does not grant access around readonly, quota, or confinement policy.
- Preserve byte arrays exactly and bound both encoded and decoded transport
  sizes. Stream with backpressure; do not buffer an unbounded source to cross RPC.
- Return the original committed entry and its lookup reference. A lookup after
  commit may observe another writer's replacement and cannot create that receipt.

## Server-side operations

`publish(parent, name, source, options)` owns its private staging. It validates
admission before acquiring the source, consumes it with bounded reads, and
compares all revision, entry, and ancestor conditions at one commit point.
`options.expected: null` requires absence; otherwise it requires the observed
backend-qualified revision. Failure before commit preserves the old namespace.

`publishBatch(files, mutationOptions)` stages every source before committing all
regular-file destinations together. Repeated single-file publication is not a
batch. Cross-provider destinations or guards that cannot be enforced atomically
must reject before acquiring producers.

Optional backup, companion removal, identity preservation, and owned cleanup
must be part of that same atomic operation when requested. By default a backup
is an independent snapshot; `backup.rename: true` retains the old inode and its
links. An owned cleanup lease must retire only the checked committed output and
must survive cancellation of the original invocation.

`unlink`, `rmdir`, `mkdir`, and `setattr` operate on retained inodes and parent
components. Enforce supplied mutation bindings with the operation, not in an
earlier RPC. Directory identity guards allow legitimate child mutations while
rejecting a moved or replaced ancestor. Unsupported metadata must fail before
partly changing an entry.

Use storage-native transactions or serialization covering every competing
mutation, including ordinary clients. A lock used only by the new RPC endpoints
is insufficient. Retire abandoned private state through session-owned cleanup;
staging pathnames are never ownership receipts.

## Errors, cancellation and ambiguous responses

Changed checked identity/revision/absence conditions fail with `FsError` code `EAGAIN`.
An occupied name refuses exclusive creation with `EEXIST`; do not conflate
this with a stale publication or cleanup receipt.
Unavailable guarantees fail with `ENOTSUP`. Preserve meaningful storage errors
such as `EACCES`, `ENOSPC`, and `EFBIG`; do not translate failures into success.
Transport error decoding must preserve the filesystem error code and safe
diagnostic, rather than exposing credentials or unrestricted server traces.

A pre-commit abort refuses the mutation. Cancellation after commit cannot undo
it and must not hide an available original receipt. For example, when publication
commits, its receipt must reach the caller even if its signal aborted
before the reply was delivered, so cleanup can be retained. Do not wrap the
whole RPC in a cancellation race that discards a successful late receipt.
Invocation-owned admitted work and cooperative cleanup must be drained; opaque
remote work cannot be forcibly stopped by aborting a local promise.

Lost replies are not evidence of rollback. Use authenticated request IDs and a
server-side outcome/receipt ledger, or an equivalent reconciliation protocol,
to recover the original committed result. Blindly replaying conditional appends
or recreating staging under a new request is unsafe. Deduplication must bind the
same operation, arguments and principal; do not replay a success for different
content. An unresolved outcome is not a successful operation or completed
cleanup. Document retention/expiry and server restart behavior for the chosen
protocol; SafeFS does not invent these distributed guarantees.

## Reusable conformance cases

`@poe-platform/safe-fs/testing/atomic` exports
`createAtomicFileSystemConformance`. Supply a fresh disposable namespace for
each case; the suite deliberately races writes, replacements, and cleanup.

```ts
import { createAtomicFileSystemConformance } from "@poe-platform/safe-fs/testing/atomic";

const cases = createAtomicFileSystemConformance({
  createFixture: async () => {
    const fixture = await createIsolatedRpcTestNamespace();
    return {
      fs: fixture.adapter,
      peer: fixture.secondClient,
      root: fixture.emptyRoot,
      dispose: () => fixture.destroyOwnedTestNamespace(),
    };
  },
  includeSymlinks: false,
});
for (const entry of cases) test(entry.name, () => entry.run());
```

`createIsolatedRpcTestNamespace` and `test` are supplied by the integration and
test runner. The fixture root must be an empty owned directory. Both clients
must implement `publish`, `unlink`, `mkdir`, `rmdir`, `setattr`, and `rename`,
with `atomicPublication` and `conditionalRemoval` on that root. Enabling
`includeSymlinks` also requires `publishSymlink`, `symlink`, and `readlink`.
The optional peer defaults to the main adapter; supplying an independent client
exercises shared server-side authority. `dispose` owns fixture cleanup.
