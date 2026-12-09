# Shell filesystem contract

Safe Bash consumes the shared `FuseFileSystem` directly. Its native operations,
retained references, streaming, publication, removal, and provider boundaries
are specified in the [SafeFS contract](../../../safe-fs/src/contracts/filesystem.md).
The [SafeFS guide](../../../safe-fs/README.md) covers public factories and options.

Commands use the invocation's native filesystem view. Path helpers traverse that
view and retain inode authority; they do not introduce a second pathname API.
Operations must preserve the invocation's signal, charging, readonly policy,
quota accounting, writable roots, and cleanup ownership.

## Shell device view selection

`ShellOptions.deviceView?: "default" | "provided"` selects the device overlay
for the constructor filesystem and every `exec` filesystem override. Omission
means `"default"`: synthetic `/dev/null` shadows backing entries, including
ordinary files, without writing their contents. `"provided"` omits that overlay
and preserves the supplied filesystem's device paths and native descriptor
capabilities. It does not manufacture missing devices or protect ordinary files
at `/dev/null` from writes. Nested execution retains the selected filesystem.

The option does not bypass operation budgets, cancellation, or retained cleanup
admission. Invalid values throw before any filesystem operation. Selection is
explicit; no metadata probe decides whether a replaceable pathname should bypass
the default overlay.

## Admission and identity

Use the selected inode's `FuseStat` and retained handle's `fileInfo` for capability
admission. Optional methods can still reject with `ENOTSUP`. A regular-file type
does not establish seekability, readiness, atomic publication, or permission
enforcement. With `permissions: false`, mode bits do not guarantee privacy.

`compareFuseInodes` compares live retained authority. Its `undefined` result
means unknown. Displayed paths and diagnostic device/inode numbers cannot replace
that comparison or a conditional revision. Comparison itself is an observation,
not a lease or a guarantee against concurrent mutation.

`FuseStat.allocatedBytes` is optional bigint allocation metadata. Zero is known;
absence is unknown. Do not infer allocation from logical size, or treat allocation
as unique physical storage or process memory.

## Publication and removal

Conditional output requires the native publication operation and its actual
backend guarantees. A separate lookup followed by write or rename cannot provide
atomic comparison. Host storage refuses unsupported conditional publication.

Empty-directory removal uses native `rmdir`; never replace it with listing and
recursive deletion. A backend's snapshot-marker profile remains weaker than
atomic empty-only removal. Ordinary `rm`, including `rm -rf`, never calls trash.
Recoverable trash is an explicit separate command and provider operation;
revision history remains independent of both.
