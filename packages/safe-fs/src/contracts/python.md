# Python filesystem translation

`PythonFileSystem` is the asynchronous, portable filesystem half of interpreter
worker RPC. The constructor receives the authoritative application `FuseFileSystem`;
`dispatch` accepts only the enumerated operation tuples. It must execute on an
event loop that the synchronous interpreter cannot block. The runtime owns that
transport and its interpreter/pipe shutdown. The service never mirrors a tree,
reopens a descriptor by pathname, or buffers a file for delayed writeback.

Paths are joined to the absolute constructor cwd without collapsing supplied
symlink-sensitive components. Path requests can instead supply `directory`, an
open directory handle defining the retained traversal root. Renames and links
can independently supply `targetDirectory` for their destination. These operands
follow directory identity across rename and pathname replacement; traversal
cannot escape the selected directory. The transport must keep both descriptors
open until the operation settles. Canonical backends remain responsible for path,
symlink, permission, mount and quota semantics. The optional `write` callback
wraps descriptor writes for shell-owned output accounting. Acquisition and
capability admission use the shared FUSE runtime. The service does not advertise
the backing filesystem's capabilities as its own supported RPC surface.

`getlk` and `setlk` accept `[handle, type, start, end]`: type is read=0,
write=1, unlock=2; ranges are absolute and half-open, with null end covering
future bytes. The service supplies an opaque invocation-owned lock identity to
all three optional provider methods `getlk`, `setlk`, and `releaseLocks`.
It never synthesizes locks from paths or stat numbers. Providers must arbitrate
against all other owners sharing the backing inode and reject conflicts with
EAGAIN atomically. The MemoryFS lock table belongs to the store, survives view
aliases and hard links, and charges retained ranges to its metadata quota.
Locks are advisory: unrelated direct file writes do not acquire them.

Descriptor close releases this session's locks on the inode even if flushing
fails; service retirement drains pending work and releases all remaining locks.
`releaseLocks` is also admitted after cancellation to implement closing a native
duplicate without closing its shared canonical handle. Scoped/mount/device views
preserve owner and retained backing identity. Other providers and wrappers must
explicitly implement the full capability or lock requests reject ENOTSUP.

`setAppend` changes append mode on the retained file descriptor, queued with its
I/O. It preserves the cursor and access rights and never reopens the pathname.

`utimes` and `lutimes` accept `[path, atime, mtime]`: numbers are milliseconds,
bigints are exact nanoseconds, and `null` preserves either timestamp.
`utimes` follows the final symlink; `lutimes` updates the link itself, including dangling links.
Only supplied fields reach the retained inode's metadata update, without reading
and rewriting omitted fields. Two nulls are a no-op; partial updates retain the
backend's normal authorization and path resolution.

`PythonStatTranslator` returns exact decimal strings in `atimeNs`, `mtimeNs`, and
`ctimeNs` for JSON transports, alongside the existing numeric millisecond fields.

Transfers, simultaneous descriptors and directory listing entries are unlimited
unless configured. `maxTransferBytes`, `maxOpenFiles`, and `maxDirectoryEntries`
accept `Infinity` to disable their admission bounds. Concrete read lengths and
transport chunk sizes remain finite. Directory enumeration uses retained FUSE
directory handles and bounded pages. `directoryNext` yields one name at a time;
`readdir` collects a listing under the same entry limit. Cancellation and entry
limits are checked before returning results to the interpreter. This does not
bound allocations already made by a backend that ignores its page budget. Transfers return the
actual partial count; no write retry is hidden. The transport additionally must
bound admitted concurrent messages and its serialized reply capacity. Errors,
including exact cancellation reasons, are propagated by the asynchronous service;
wire errno translation belongs to the worker boundary. Unknown operations refuse.

`close` stops admission, cancels cooperative operations, drains admitted work and
closes every owned descriptor. A late acquisition is closed before cancellation
settles. Noncooperative provider work cannot be forcibly interrupted, and close
waits for it. A failed close is observable and does not prove the provider released
its external resource. An owner must register cleanup before the first dispatch.

Before service retirement begins, a canceled caller may still dispatch a
validated descriptor `close` request. Content operations retain cancellation
precedence. This release path cannot open, read or mutate files and does not
reopen service admission after `close()` has begun. The transport must drain a
descriptor's admitted work before releasing it.

`translatePythonOpenFlags` translates the pinned Emscripten flag ABI. Exclusive
creation delegates directly to canonical acquisition; O_NOFOLLOW is supported
with O_CREAT|O_EXCL or anonymous O_TMPFILE acquisition. Other unsupported flags refuse before effects. General
no-follow acquisition, retained fchmod/futimes, and unqualified provider guarantees
are not synthesized. Guest unlink requires canonical unlink, never weaker rm.

Interpreter integrations retain an invocation-local umask, initially `022`,
and intercept the pinned `__syscall_umask_js` import without calling host umask.
Creation modes are masked before canonical open/mkdir dispatch; chmod and
existing-file opens retain their modes. The real adapter's `exactMode` option
sets the final mode on newly acquired entries without applying a second host
mask. File acquisition uses exclusive creation to distinguish new entries from
existing ones; recursive exact-mode mkdir is unsupported. Remote permission
metadata remains subject to each backend's advertised permission support.

`PythonStatTranslator` assigns invocation-local guest device and inode numbers.
When a provider supplies `identityDomain` and backing inode metadata, aliases
share the same guest identity. Otherwise, retained FUSE tokens identify entries.
The constructor can bound the number of translated inodes; the default is unlimited.
Opaque FUSE tokens never cross RPC. Exact sizes, allocation counts, timestamps
and device numbers are checked against the guest ABI's numeric limits.
Runtime bootstrap/std-library storage and namespace collision admission belong
to the runtime mount integration, separately from this application filesystem.

Exclusive opens do not follow the final entry: a self-loop returns EEXIST from
atomic creation. Unsupported descriptor operations and read-only mutations
are refused by the owning FUSE provider before effects.
