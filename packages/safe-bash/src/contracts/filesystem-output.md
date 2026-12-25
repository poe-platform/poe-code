# Filesystem Output Lifecycle Specification

File output retains a FUSE inode and handle for its lifetime. Shell redirections,
`tee`, curl body files and curl header files share `openFileOutput` from
`safe-bash-contracts`. Path traversal happens during acquisition; subsequent
operations use the acquired resource across rename and unlink.

This contract preserves output ownership, backpressure, cancellation and shared
Shell byte admission. It does not promise transactions across files, rollback of
completed incremental writes, total memory bounds or preemption of arbitrary
host work. MUST and MUST NOT identify required and prohibited behavior.

## Acquisition and output ownership

```ts
interface FileOutputOpenOptions {
  readonly flag: "w" | "a" | "wx";
  readonly mode?: number;
  readonly ownCleanup?: boolean;
}

const output = await openFileOutput(context, path, { flag: "wx", mode: 0o600 });
```

`openFileOutput` acquires a write-only retained descriptor through
`openCommandFile` and `openFuseFile`. The provider owns authorization, exclusive
creation, truncation and append semantics. Unsupported mutations fail rather
than selecting another filesystem API. Mode is an initial creation request,
subject to the provider's permission and umask semantics. The flag and mode are
captured before asynchronous acquisition. `ownCleanup` requests separate cleanup
authority for the acquired entry; that authority must be closed or removed
explicitly and is independent of descriptor release.

Cleanup is enrolled before acquisition. The returned `FileOutput` exposes
`sink`, `signal`, `descriptor`, `finish()` and `abort(reason)`. The descriptor
shares the sink's retained resource and admission boundary.

```text
register cleanup → acquire inode + handle → serialize admitted writes
                                            ├─ finish: drain → flush → release
                                            └─ abort: cancel → drain → discard/release
```

Finish, abort and descriptor release stop new admission. Already admitted
cooperative writes are drained before the resource is released. Repeated
finalization joins the same work. Abort requests discard of unpublished state;
it cannot undo bytes already published by an incremental provider. An opaque
host promise cannot be forcibly interrupted.

## Streaming backpressure, cancellation and budgets

Concurrent sink writes are serialized in invocation order. Each write is split
into fragments of at most 64 KiB and awaits the provider's result. Partial writes
retry the remaining bytes; a nonempty write making zero progress fails with
`EIO`. Callers MUST NOT mutate submitted buffers until their write settles.
The output helper does not construct a complete-file mirror.

By default, file output uses the enclosing Shell's cumulative output ledger.
Standard output, redirections and `tee` destinations charge their actual output
destination. Reusing an enrolled sink through invocation forwarding does not
charge its bytes twice; replacing a sink does not inherit its enrollment.
Direct hosts without a Shell budget binding own their limits and cleanup.

For descriptor output, `FileOutputContext.outputBudget: "independent"` skips the
Shell byte charge only; `publishFileOutput` still uses the Shell budget binding.
Curl body files (`-o`, `-O`) and header files (`-D`), including the shared wget
transfer path, use independent `maxDownloadBytes` and `maxHeaderBytes` admission.
Filesystem quotas, cancellation, backpressure and cleanup still apply. Stdout
(`-o -`, `-D -`), stderr, write-out text, pipelines and shell redirections remain
subject to `ShellLimits.maxOutputBytes`.

Writer failure closes the sink's owned-output capability and aborts its signal.
Enrolled producers can observe failure while waiting for input. Cleanup joins
admitted cooperative writers and response disposal. Root cancellation and
operation failures preserve their exact reasons, including falsey values.
Forwarded descriptor-operation cancellation does not cancel unrelated output.

`ByteSink[outputFailure]` carries a producer failure through pipeline and budget
wrappers even when the command maps that failure to an exit status. This prevents
a failed prefix from being finalized as successful EOF. A nonzero command status
alone is not a stream failure: `false > file` still opens and truncates the file.
An ignored writer error still fails redirection completion. Finalization retains
an already nonzero command status and the runtime's caller-cancellation and
escaping-control-failure precedence.

## Retained command descriptors and counted output

`openCommandFile` returns `CommandFileDescriptor`. It exposes retained `ino` and
`attr`, optional separate `cleanup` authority, and these operations:

| Operation | Contract |
| --- | --- |
| `getattr`, `fileInfo` | Query the retained resource; unavailable file information remains unknown. |
| Optional `probeRead` | Report `ready`, `blocked` or `unknown` without consuming bytes. |
| `seekEnd` | Return the provider's retained EOF as a bigint, or refuse unsupported seeking. |
| `read(offset, size)`, `write(offset, bytes)` | Use bigint offsets and enforce the acquired access mode. Writes return an accepted byte count. |
| `append(bytes)` | Use the provider's append operation and return its receipt. |
| `setattr`, `flush`, `fsync` | Preserve provider metadata and synchronization semantics. An absent `flush` is a no-op; absent `setattr` or `fsync` fails with `ENOTSUP`. Memory synchronization is not durable storage. |
| `release` | Close admission, drain admitted work and release the retained handle. |
| `acknowledgeReleaseFailure(reason)` | Acknowledge an exact handled release failure for registered cleanup. |

Descriptor operations are serialized. Release during acquisition closes
acquisition admission and drains any late resource. Normal release drains work;
cancellation also prevents queued work from starting and reaches active provider
operations. No descriptor operation reopens the pathname.

A command may acknowledge a settled release failure after mapping it to its exit
status. Diagnostic mappings require successful diagnostic delivery; silent EPIPE
mapping to 141 does not. Only the recorded reason, compared with `Object.is`, is
accepted. Wrong or premature reasons return false; repeated acknowledgement is
idempotent. Explicit repeated release still rejects with the original reason,
while registered cleanup does not replay the acknowledged failure. Acknowledgement
does not consume open/write failures or suppress cancellation. A first
acknowledgement after the descriptor's context or scope has aborted returns false.

The internal `cleanupFailurePrioritySignal` identifies caller cancellation that
outranks a teardown failure. It is captured before acquisition and does not
replace operational signals. Omission checks the context and open-request
cancellation signals. It does not skip
draining or infer cancellation provenance from exception text or reason equality.

`bindFileOutputBudget` binds sink and counted writes to the invocation cleanup
owner. Writable descriptor acquisition checks that an enrolled budget supports
counted writes before creation or truncation. `writeFileOutputCounted` validates
a safe integer count between zero and the submitted length. The runtime reserves
the requested bytes before invoking the writer, then refunds only a known unused
portion. Invalid counts and unknown failures retain the conservative charge.
A partial-write retry is a new admission. Output accounting measures cumulative
write traffic, independently of filesystem storage quotas.

Ordinary cancelled writes retain conservative admission. Internal enrolled output
may use `preserveWriteReceipt` to settle a successful admitted count while
draining; cancellation is still reported by the enclosing operation. The counted
callback can invoke its writer once and cannot retain it for later admission.
The helper drains an admitted writer even if the callback fails without awaiting
it, preserving buffer ownership and the primary failure unless cancellation
takes precedence. Shell descriptor paths enrolled by the internal
`budgetedFileOutput` hook skip an additional descriptor charge.

## Redirection visibility and guarded publication

Independent redirection opens have independent positions; duplicated descriptors
share their resource and position. Renaming or unlinking an open target does not
redirect later writes to a replacement pathname. Nested truncation preserves an
outer handle's position. Append uses the provider's retained append contract.

Visibility and append atomicity remain provider-specific. Incremental output may
publish individual fragments, including separate word and newline writes from
one command. A staged provider can publish on successful completion. Neither
behavior implies a transaction across descriptors or files, and failure of one
`tee` destination does not roll back another completed destination.

`publishFileOutput` uses FUSE `publish` with the destination's expected revision
or expected absence and the resolved ancestor guards. It accepts regular-file
destinations with revision information, preserves an existing mode masked to
`0o7777`, and budgets source bytes before publication. Non-file destinations fail
with `EINVAL`; missing revisions or conditional publication fail with `ENOTSUP`.
It never substitutes an unsafe
rename or retries without the predicate.

## Direct text-program writes

Assembled awk named-file writes, sed script-output writes and sed in-place
replacement writes MUST share the enclosing Shell `maxOutputBytes` ledger.
Admission is cumulative across files, repeated overwrite/append operations,
close/reopen cycles and nested commands. Opening another destination MUST NOT
create a fresh allowance.

A due buffered group may use `FileOutput.writeRecords`. The descriptor selects the largest complete-record prefix that fits immediately before counted admission. The shell supplies a synchronous remaining-byte reader with its bound budget; opaque legacy budgets and already-budgeted descriptor aliases keep individual record writes. Short receipts refund unused reservation, and the next record is rejected only after the admitted prefix has drained. This does not move command flush or observation boundaries.

Each submitted byte MUST be charged once before its direct host write. An
over-limit write MUST fail before that call; exactly fitting writes remain
admissible. Failed admitted writes retain their charge. Existing completed
effects need not be rolled back. Zero bytes consume no allowance but still
perform the requested creation or truncation.

Direct writes MUST retain their flags, visibility, evaluation/error ordering
and awk `close()` reopening semantics. They MUST NOT become persistent buffered
streams or count filesystem-internal rewrite traffic. Cancellation is checked
before admission and preserves the caller's exact reason. Admitted host writes
remain observed and drained without accumulating per-write cleanup callbacks.

Sed publishes the backup and edited replacement in one guarded filesystem
operation. For regular-file inputs, the accepted inode profile depends on the
command implementation:

| Route | Backup identity | Retained input handles and original hard-link aliases |
| --- | --- | --- |
| TypeScript sed plugin, including the Safe Bash adapter | The original inode moves to the backup name. | Continue accessing that inode; later writes also change the backup. |
| Native Rust sed (`NativeOnly` and WASM `forceNative`) | A fresh, independent snapshot inode. | Continue accessing the original inode; later writes change neither the backup nor the edited file. |

Both routes replace the edited path with a new inode. Retained handles to an
overwritten backup continue accessing its displaced inode, independently of the
new backup and edited file. Native snapshot isolation is intentional; matching
initial backup bytes does not establish GNU inode or retained-handle parity.
A bridge follows the TypeScript profile only when it executes the TypeScript
plugin; selecting a bridge-capable backend alone does not change native behavior.

Both profiles MUST retain source and backup revision checks, directory ancestry
guards and atomic publication. Unsupported or rejected publication leaves both
entries unchanged. The output budget counts replacement bytes, not internal
snapshot or rename traffic. See the [sed contract](../../../safe-bash-command-sed/README.md)
for the command's path and backend requirements.

## Validation

Focused descriptor/output contracts, command tests and shell lifecycle tests
cover retained identity, partial writes, byte admission, cancellation, release
failure ownership and visibility. Built public consumers additionally exercise
the exported API; source-only checks do not establish packed-package behavior.

| Requirement | Required evidence |
| --- | --- |
| Shared admission | Exact and over-limit awk/sed writes, mixed stdout/files, multiple destinations and nested invocation. |
| Pre-write ordering | Rejected bytes cause no host write; failed admitted writes retain their charge. |
| Retained identity | Rename/unlink, replacement paths, independent and duplicated redirections. |
| Streaming | Binary/split UTF-8/empty input, backpressure, partial writes and zero progress. |
| Cleanup | Exact falsey failure reasons, cancellation, held acquisition/writes and handled release failures. |
| Publication | Revision and ancestor conflicts, unsupported publication and provider-specific visibility. |

These contracts require matching byte and namespace effects. Local unit tests do
not establish deployed-provider durability, interoperability or universal parity.
