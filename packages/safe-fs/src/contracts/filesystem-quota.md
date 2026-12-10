# Filesystem quotas

`createQuotaFuseFileSystem(core, limits)` creates a native FUSE view. It borrows
its backing filesystem and owns its own inode references and handles. Destroying
the view drains admitted operations and retires its resources without destroying
the backing filesystem. There is no path-based quota interface.

All limits are optional, default to `Infinity`, and accept nonnegative safe
integers or `Infinity`. The constructor snapshots them before asynchronous work.

| Limit | Meaning |
| --- | --- |
| `maxBytes` | Aggregate logical bytes across the visible namespace and retained unlinked storage. Hardlink and mount aliases count separately. |
| `maxFileBytes` | Maximum size admitted by file opens, creation, writes, appends, resizing and publication. Oversized existing files refuse with `EFBIG`, including read opens. |
| `maxOpenFiles` | File handles, including acquisitions in progress and releases that have not settled. Exhaustion refuses with `EMFILE` before opening or creating. |
| `maxScanEntries` | Maximum entries visited by an aggregate quota census. |
| `maxScanDepth` | Maximum directory depth visited by a census. |

Aggregate exhaustion reports `FileSystemQuotaError` with `code: "ENOSPC"`.
Census limits report `EFBIG`. Aggregate usage does not prevent ordinary reads;
an explicit per-file size limit independently governs admission. Unlimited
aggregate quotas do not require namespace scans for per-file enforcement.
Metadata-only changes, including permission recovery, do not run byte admission.
Memory-backed accounting counts locked directory contents without requiring
read/search permission; ordinary access still enforces those permissions. A
backend that cannot inspect inaccessible storage must refuse the census rather
than omit its bytes.

Mutations and their admission scans share one queue. Queued creations reserve
handle capacity only when they reach acquisition, so a publication can consume
and close a reader from the same view. Failed acquisitions retire any acquired
handles and cleanup leases. Closing handles remain charged until the backing
release completes, including when close fails.

Writes preserve positioned I/O, atomic append receipts, streaming information
and backpressure. Each mutation checks growth before calling the backing inode
operation. Accepted streaming prefixes remain if a later chunk exceeds a limit;
the view does not buffer the whole stream or roll back completed writes.

Atomic publication counts the replacement, any backup snapshot, and retained
original storage. It checks retention again at the backend's synchronous commit
boundary, including acquisitions made by the producer and pending cleanup.
Without backend commit inspection, replaced storage is conservatively retained
in the projection. Unsupported backup publication refuses before consuming the
producer. Native OS conditional publication remains unsupported unless the
backend supplies a genuinely atomic comparison and publication operation.

Accounting is local to this view. External writers and independently created
views are not locked. Keep backing mutation authority private when this quota is
a policy boundary. Backing storage limits still govern allocations, snapshots
and version history independently of the view's logical-byte accounting.
