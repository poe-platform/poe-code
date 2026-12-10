# Native filesystem contract

`FuseFileSystem` is the shared inode interface used by SafeFS, Safe Bash,
SafeJS, and versioned storage. The authoritative declarations are in
[`fuse.ts`](./fuse.ts). Path helpers perform traversal over this interface;
providers do not implement a second pathname filesystem or expose a `.fuse`
projection.

## Retained authority and lifetime

`root` belongs to a filesystem instance until destruction. Each successful
`lookup` and entry-returning mutation acquires one lookup reference, including
aliases. `forget(ino, count)` retires exactly those references. An open file or
directory handle is independent: forgetting a lookup does not close its handle,
and closing a handle does not forget a lookup.

Tokens are opaque and qualified by their owning view. A copied stat, numeric
inode, path, or foreign token cannot authorize an operation. Retained files stay
attached to the acquired resource across rename, unlink, and replacement.
`compareFuseInodes` compares live authority and returns `undefined` when proof
is unavailable. Diagnostic `identityDomain`, `dev`, and `ino` metadata cannot
replace that proof.

`release` and `releasedir` revoke a handle immediately. A view may defer backing
cleanup while admitted work borrows the handle, so a reentrant release does not
wait on its own caller. Resolved release transfers cleanup ownership; it does
not prove storage was reclaimed. `destroy` drains deferred cleanup and reports
its failures. Idle cleanup failures are returned by the cleanup operation.
Inode references and handle borrowing remain separate.

Destruction closes admissions synchronously, drains admitted operations, and
attempts every owned retirement. Repeated destruction returns the same outcome.
Borrowed wrappers retire their own acquisitions without destroying shared
backing storage. Object-publication providers explicitly take ownership of their
supplied store. An admitted cleanup transfers ownership even when it rejects;
do not restore reference counts or blindly retry it after ambiguous failure.

## Traversal and confinement

Native names are single components of Unix bytes. Empty names, slash, NUL, `.`
and `..` reject. Providers snapshot mutable names before asynchronous work.
Methods operate on retained parents and do not follow symlinks. Shared helpers
accept strings or `BytePath`, preserve component traversal, and enforce mount,
root, symlink, and optional path-budget boundaries.

`resolveFusePath` returns retained authority plus a `forget()` cleanup.
`openFuseFile` returns an acquired inode/handle and a `release()` cleanup that
owns both acquisitions. Use `finally` for these lifetimes. Final-symlink refusal,
exclusive creation, access, truncation, and synchronization admission happen
before effects; unsupported guarantees fail explicitly.

`scopeFuseFileSystem` applies operation charging and cancellation. Its optional
`writableRoots` snapshot retained inode and ancestor bindings; reads keep the
namespace while writes descend only through authorized roots. Wrappers preserve
readonly and quota policy and do not expose backing authority around it.
Atomic mutation requires the backend to validate all supplied entry and ancestor
bindings at commit, including each retained handle write or append after open.
Moving a parent out of a writable root invalidates those guarded operations.
Native host storage rejects unsupported atomic guards before effects.

## Files, streams, and metadata

Offsets, file lengths, allocation, and nanosecond timestamps remain bigint.
Native file offsets use the nonnegative signed-64-bit profile. Do not convert
through JavaScript numbers or millisecond timestamps. Size limits, access,
permissions, and unsupported metadata fields are validated before mutation.

`changeVersion`, when present, is a backing inode display version for equality
comparison within the same `identityDomain`, `dev`, and `ino`. It lets consumers
detect changes when timestamps and size match. Composed directory listings may
change independently of that backing inode. Absence means unknown; it never
replaces the opaque `revision` used for conditional mutations.

`read(ino, fh, offset, size)` returns at most the requested bytes. `write` reports
actual settled progress, including partial progress before cancellation.
`append` chooses EOF and writes as one backend operation; its optional resulting
position is an operation receipt, never reconstructed by a later stat.

`fileInfo` distinguishes seekable handles, collectable whole-file inputs, and
conditional-publication handles. `probeRead` returns `ready`, `blocked`, or
`unknown`; EOF is ready. Readiness neither grants access nor promises a
successful read. Absence of observation support differs from an unknown result.
Release drains admitted observations.

`readFuseFileStream` reads bounded windows through one retained handle, defaults
to 64 KiB, and preserves backpressure. Chunks are borrowed until iteration
advances. Early return interrupts pending reads and retires the handle and
lookup. Arbitrary positioned starts require seekable input. Whole-file collection
of open-ended streams requires an explicit finite byte cap. Ordinary writes can
leave settled partial bytes on failure; use atomic publication when all-or-nothing
replacement is required.

`flush` settles buffered publication. `fsync` requests storage synchronization;
support must be admitted before a copying caller creates or truncates output.
A memory backend can complete volatile synchronization without claiming durable
storage. Conditional object writers can release with `discard: true` to retire
unpublished changes; normal release publishes according to their documented
profile. See [object publication](./object-publication.md).

## Directory streams

`opendir` owns an independent cursor. `readdir` accepts that handle's unsigned
64-bit cookie and a bounded entry count. It returns byte names and continuation
cookies without acquiring child lookup references. Zero-size probes do not
consume entries. Cookies belong to their handle; providers validate and snapshot
pages before returning them.

`iterateFuseDirectory` preserves backend order and lazy acquisition. It closes
on completion, early return, failure, and cancellation. Configured `maxEntries`
rejects overflow rather than silently truncating. Wrappers preserve backpressure,
confinement and cleanup. Remote S3 cursors fetch service pages lazily; they retain
one entry page plus continuation-token history for cycle rejection. Native host
cookies reflect native directory visibility rather than a sorted snapshot.

## Creation, publication, and removal

`create` acquires one lookup and one file handle and reports whether this
operation created, opened, or truncated the file. `createAnonymous` acquires a
private regular inode and read/write handle in a retained directory's storage
domain. It has no namespace entry and link count zero until explicitly linked.
Do not emulate anonymous creation with named create/unlink. Final retirement
reclaims an unpublished anonymous file.

`publish` consumes a byte source privately, then atomically compares the current
entry revision and commits in its retained parent. `expected: null` requires
absence. Source failure or conflict leaves the destination unchanged. A
successful commit returns its receipt even if cancellation arrives afterward.
Producer iteration begins only after admission; an unstarted producer remains
caller-owned when admission refuses it. See
[conditional publication](./conditional-publication.md) for backup, identity,
and companion-removal semantics.

Ordinary unlink, empty-directory removal, and recursive removal retain their
usual semantics and never call trash. `removeTree` atomically detaches a checked
tree where supported. `removeRecursive` is explicitly non-atomic, reserves
configured aggregate limits before deleting, and refuses conditional receipts.
Revision history is independent of trash. Only explicit `trashPut` creates a
recoverable trash item.

`snapshotRmdir: true` on a directory qualifies removal of its child directories:
the provider checks a snapshot of emptiness and deletes a directory marker.
A concurrent child may survive the successful removal. S3 declares this weaker
profile. Mounts preserve it for the selected writable directory; read-only views
refuse removal. Consumers requiring strict empty-only removal, including
`find -delete`, reject this profile before mutation. Overlays reject such upper
removal before publishing whiteouts, so a surviving child cannot be hidden.

An optional removal receipt contains the entry and parent metadata captured by
the removal operation. Remaining hardlinks can use the resulting revision;
a later stat cannot recreate that receipt. Unsupported guarded removal rejects
before mutation. `rename` with `noReplace` requires actual atomic absence
semantics; a separate existence check followed by rename is insufficient.

`FuseTreeCleanup` owns cleanup independently of an invocation's cancellation.
It verifies that the retained parent/name still identifies the acquired object,
preserves foreign replacements, and retires after one remove or close attempt.
`close` retires without removing data. Cleanup is not a general bypass around
filesystem policy.

## Capabilities and provider boundaries

Optional methods are supported only within the backend's documented limits.
`FuseStat` supplies selected-resource admission fields such as
`conditionalRemoval`, `treeRemoval`, `treeCleanup`, `anonymousFiles`,
`atomicPublication`, and `preserveIdentityPublication`. Per-handle information
supplies streaming and publication distinctions. Unknown is not permission to
attempt a destructive fallback.

Memory supports native retained identity and atomic mutations. Mount, readonly,
quota, device and scoped views preserve the selected backend's guarantees while
enforcing their own policy. Quotas include retained unlinked bytes and pinned
object generations until retirement.

Host storage uses native descriptors and refuses conditional publication and
atomic ancestry comparison it cannot enforce. Native stat tuples can remain
unchanged across content writes, so guarded `getattr` rejects detected stale
receipts with `EAGAIN` and otherwise rejects `ENOTSUP`; even a fresh matching
receipt cannot certify an exact observation. This includes foreign writes and
every native mutation path. Ordinary metadata observation remains available.
ZIP seekable reads, including `unzip -p`, require exact revision guards and
therefore reject native host archives with `ENOTSUP` before emitting member
bytes. Use a provider with exact guards, such as memory. Native ZIP reads would
need a separately qualified immutable, bounded input path; retained host
descriptors alone do not provide one.
Ordinary S3 and WebDAV retain
remote transport limitations; non-atomic S3 rename is opt-in and reports partial
progress. Immutable object stores must provide real version leases and atomic
publication. None can gain stronger guarantees through a metadata flag, callback
comparison, or client-side lookup/write sequence.
