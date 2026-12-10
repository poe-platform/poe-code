# Conditional byte publication

`FuseFileSystem.publish(parent, name, source, options)` publishes into a retained
parent directory. The provider consumes the source privately with backpressure,
then compares and commits as one backend operation. Ordinary writes, rename,
or a client-side stat/check/write sequence do not provide this guarantee.

`options.expected` is a backend-qualified `FuseRevision` from the observed entry,
or `null` to require absence. Revisions are opaque receipts; matching bytes,
paths, timestamps, or diagnostic inode numbers cannot recreate them. Stale or
foreign receipts reject with `EAGAIN`. Providers validate requested ancestor and
entry bindings in the same commit.

Admission checks access, policy, optional metadata, quotas and supported flags
before acquiring the producer's iterator. Unstarted producer resources remain
caller-owned on refusal. Once acquired, consume the complete source with bounded
reads and backpressure, honor cancellation, and close it on failure. `maxBytes`
limits total admitted bytes; backend storage and working-memory quotas remain
independent. Never acknowledge a partially consumed source or expose partial
replacement bytes.

Producer failure, upload failure, conflict, and cancellation before commit leave
the old namespace intact and retire private work. Cancellation after a successful
commit cannot roll it back: return the committed entry and its lookup reference.
Cleanup failure after commit must not be represented as an uncommitted write.
The caller owns the returned lookup until `forget`.

Optional `publishBatch(files, mutationOptions)` stages all sources before one
storage transaction installs the regular files. Each `FuseBatchFile` supplies
`parent`, `name`, `source`, `expected`, and optional `mode`, `maxBytes`, `atimeNs`
and `mtimeNs` with the same types as single-file publication. Parents may differ
within the owning storage session. Results follow input order, each with one
lookup reference to forget. The shared mutation options guard all outputs;
duplicates, invalid inputs and unsupported routes reject before any iterator is
acquired. Source failure, cancellation, quota failure or stale guards leave all
destinations unchanged. Batch publication has no backup, cleanup, identity
preservation or companion removal options. Repeating `publish` cannot emulate it.

Memory supports batches. Scoped, device and single-mount views forward them with
their existing authority and cancellation. Overlay batches require parents
already present in the upper layer and atomic lower observations where needed;
they never create upper ancestors before publication. Unsupported overlay guards,
cross-provider routes and quota views refuse batch publication.

Default publication replaces the destination binding. Existing handles keep
reading their original retained inode. `preserveIdentity: true` instead updates
the existing regular inode, including hardlink aliases and open handles, in the
same atomic operation; it requires an existing expected revision and explicit
backend support. Requested mode and nanosecond timestamps must be honored or
refused before effects.

An optional `backup` atomically snapshots the replaced entry into a fresh backup
inode and detaches the replaced name. Existing handles and aliases cannot change
backup bytes. An optional `remove` list retires checked file/symlink companions
in the publication commit. Providers unable to perform the entire requested
operation atomically reject before mutation. A partial backup or a sequence of
unlinks is insufficient.

`ownCleanup` atomically acquires cleanup authority for the committed output.
The lease is independent of the invocation signal, checks the committed revision,
and cannot remove a foreign replacement. It must be retired by `remove` or
`close` even when the invocation is canceled.

Mount, readonly, scoped and quota views preserve their policies and selected
backend authority. A wrapper must refuse a guarantee it cannot enforce; it must
not expose the backing provider as a workaround. Native host storage has no
atomic conditional publication and rejects it. Ordinary S3/WebDAV operations do
not establish this contract. For immutable backend generations and bounded
private writes, implement the [object publication store](./object-publication.md).
