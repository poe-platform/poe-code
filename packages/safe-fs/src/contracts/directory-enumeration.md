# Directory enumeration

Native directory enumeration uses retained `opendir`, bounded `readdir` pages,
and `releasedir` from [`FuseFileSystem`](./fuse.ts). Path callers use
`iterateFuseDirectory` or `readFuseDirectory`. Enumeration order belongs to the
backend; callers requiring order must sort explicitly within their own budget.

## Admission and ownership

`opendir` acquires one independent directory handle. It retains the selected
inode across rename or unlink and does not reopen a former path. A returned
entry's byte name and type are observations, not child inode authority; acquire
children through lookup. Providers snapshot mutable page contents before
returning them.

Each `readdir` request supplies an unsigned 64-bit continuation cookie and a
bounded maximum entry count. Returned cookies belong to that directory handle.
Zero-entry requests probe without consuming entries. Wrappers validate page
shape, names, counts, cookie progress and cancellation before admitting results.
Foreign or invalid handles are refused; a caller cannot manufacture authority by
copying a cookie.

`iterateFuseDirectory` opens lazily, applies backpressure between pages, and
retires its handle and lookup on EOF, early return, cancellation or failure.
An admitted operation may finish while release revokes new admissions; cleanup
drains admitted work. Reentrant cleanup must not wait on its own operation.
Destruction owns deferred cleanup and reports its failures.

## Per-listing limits

`ReadDirectoryOptions.maxEntries` is an optional nonnegative safe integer or
`Infinity`. Zero accepts an empty listing. Omission or infinity adds no caller
cap; backend-specific limits still apply. Invalid values reject with `EINVAL`.
A listing exceeding a finite cap rejects with `EFBIG`, never silently truncates.
The iterator can inspect the next candidate to detect overflow.

This is an entry-admission budget, not a total traversal, byte, CPU, wall-clock,
JavaScript heap or process-memory bound. A transport response can allocate its
own page before a consumer observes it. Command-owned sorting and recursive
walking have separate budgets. Concurrent writes can alter a live listing;
enumeration does not imply a namespace snapshot.

## Backend and wrapper behavior

Memory uses independent retained cursors and bounds returned pages. Native host
storage uses native directory handles; its cookies reflect platform behavior.
Static directories can be replayed, but concurrent changes may duplicate, omit,
shift or invalidate a resumed position.

S3 opens without fetching the complete listing. Each `readdir` lazily fetches
service pages and retains one bounded entry page. Continuation-token history
rejects cycles; total token storage grows with consumed pages. Rewinding beyond
the retained page replays requests. Configured `maxListEntries` bounds entries
and service-page traversal, including empty pages. Scoped budgets charge actual
transport requests during enumeration, including collision checks. Malformed
pages, repeated tokens, and file/prefix collisions reject explicitly.

Mount, overlay, readonly, quota, device and scoped views preserve the native
cursor lifetime and their policy boundaries. Synthetic mount entries, overlay
whiteouts, and duplicate backing entries must not expose hidden names. Wrapper
merging may inspect more candidates than it returns; a result-entry cap is not
a bound on all backend work.

The optional kernel bridge uses bounded backend pages and response buffers.
Kernel cookies are private to their open directory. Reusing a buffered page
must revalidate current authority without advancing the retained stream.
Kernel behavior requires qualification in the corresponding host environment.
