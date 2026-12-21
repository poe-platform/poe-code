# SQLite rollback-journal locking on the Poe filesystem

Status: proposal for review, not an implementation or a claim of production support.
Prepared 2026-12-21. WAL is excluded. No new public SQLite API is proposed.

## Recommendation and scope

SQLite needs reliable coordination when connections share a database. Best-effort locks are unsafe: after a lost response or an expired lease, an old writer must not be able to write after a new writer takes over. Timeouts may cause an operation to fail; they must never turn an unknown result into success.

The public SafeFS API already has optional `getlk`, `setlk` and `releaseLocks`. The larger work is behind that API: server-owned locks, owner identity across RPC, cleanup, fencing and durable journal ordering. Adding three forwarding methods does not deliver safe `sqlite3.connect('/workspace/file.db')`.

Under the requested small-change constraint, leave direct shared file-backed SQLite unsupported until the gates below pass. A transport-only PR would be small but would not enable production use. A private in-memory database needs no shared filesystem locks. A private copy with an atomic, conflict-checked publish is another possible product, but has different semantics and is not proposed as a transparent replacement for live connections.

Scope of this proposal: nonblocking POSIX byte-range locks and SQLite rollback journals on one supported backing provider. No WAL, lock broker service, background lock-renewal subsystem, generalized distributed mutex API, or silent single-writer fallback.

## What the code currently does

Inspected Poe `df9e0b71385b7b3157fe0bde63e1d1b75d19732d` and poe-code `af272713b9` (the inspected aggregate checkout). These findings describe source, not a newly verified deployment.

| Layer | Existing behavior | Consequence |
| --- | --- | --- |
| SafeFS `src/contracts/fuse.ts` | Opaque owners; read/write/unlock ranges; exclusive end; `null` means future EOF; conflicts reject `EAGAIN` | Keep this public API. All three methods form one capability. |
| SafeFS memory store | Range-lock implementation exists | Reuse its semantics and tests as reference, not its process-local storage for the distributed provider. |
| SafeFS Python bridge | One owner per filesystem session; descriptor close releases owner/inode locks, including duplicate close | Preserve POSIX behavior; coordinate operations across handles, not only within each handle queue. |
| Poe sandbox `sandbox/filesystem.ts` | Lock methods absent; child-created owner objects serialize by value | Adding method names alone loses owner identity. |
| Versioned filesystem | Retained inode handles, organization transactions, session leases and expiry already exist | Reuse these for authority and fencing; do not create an unrelated lock service. |
| Versioned filesystem `fuseFsync` | Explicitly returns `volatile`; adapter accepts `volatile` and `storage` | Current source does not establish crash durability. `volatile` is not proof that deployed PostgreSQL loses writes; its durability contract is unspecified here. |
| Session renewal | Excluded from organization mutation serialization | Renewal, expiry collection and replacement lock grants need one coherent ordering. |
| Separate SQLite engine | Imports WAL snapshots and restores WAL headers | Disabling a pragma in Python would not implement the requested no-WAL policy across SQLite paths. |

## Who owns a lock

```mermaid
flowchart TD
  A[Python SQLite instance] -->|opaque owner, retained descriptor| B[Sandbox RPC host]
  B -->|channel-bound owner ID| C[Versioned filesystem adapter]
  C -->|session, owner, handle, byte range| D[Filesystem service]
  D -->|short serialized transaction| E[(PostgreSQL lock rows)]
  D -->|same session and inode checks| F[Database and journal I/O]
  G[Close or expired session] -->|fence old I/O before deleting locks| D
```

A lock identifies a backing inode, not a path and not a JavaScript object local to one worker. The key is organization + inode + provider session + owner. A different SQLite Wasm instance gets a different owner. Connections inside one SQLite library retain SQLite's own process-local coordination; do not arbitrarily assign each connection an independent POSIX owner.

The sandbox maps bounded channel-local owner IDs to host-owned opaque identities. A child cannot supply another channel's owner or choose a server session. The adapter translates opaque owners into tokens scoped to its existing provider session. Ordinary file API calls remain unchanged unless the fencing investigation below proves that session-wide retirement cannot be integrated safely.

## Server representation and acquisition

Add an organization-scoped PostgreSQL migration, following the existing FUSE session tables' RLS, grants and cleanup conventions:

- Owner state: session, opaque owner token and runtime/channel lifecycle state. Closed owners cannot be recreated by a delayed request. Bound retained tombstones by the existing request-admission lifetime and retire the whole session before forgetting evidence needed to reject old requests.
- Lock intervals: organization, inode, session, owner, start, exclusive end (nullable), read/write kind. Index conflicts by organization/inode and cleanup by session/owner. Unlock is an operation, not a stored lock kind.
- Handle participation: retain which owner/inode locks were acquired through which live handles. Do not attach a merged range to one arbitrary descriptor and lose cleanup obligations for the others.

Use exact offsets, not lossy JSON numbers. Validate decimal-string transport bounds, nonnegative start, end greater than start or null, lock type, handle access and quotas. SQLite's lock bytes fit the Python bridge's current safe-integer range. Do not widen Python's ABI just for these offsets.

Within the existing short organization mutation transaction:

1. Validate the live session, admission deadline, owner generation, retained handle, backing inode and permissions.
2. Reconcile expired sessions under the same serialization; fence their handles before making their locks available.
3. Accept only ordered, single-delivery mutations. The client allows one outstanding mutation per owner across handles and never retries an ambiguous acquire or unlock. Verify the complete HTTP path does not replay requests. If single delivery cannot be established, a minimal per-owner high-water mark is required to reject stale duplicates; fail closed rather than invent a replay-result subsystem.
4. For `getlk`, exclude this owner's intervals and return a conflicting range or no conflict. This is an observation, not a reservation.
5. For `setlk`, check other owners first. Overlapping read/read is allowed; any overlap involving write conflicts. On conflict, return `EAGAIN` and leave existing locks untouched.
6. Apply the caller's interval split/merge/replacement or unlock atomically, acknowledge only after commit.

Never hold a PostgreSQL transaction or pooled connection for the lifetime of a SQLite transaction. Persist lock rows between short filesystem calls. No blocking wait queue is required: SQLite receives contention and uses its own bounded busy handling.

SQLite remains responsible for its byte ranges and state machine: SHARED → RESERVED → PENDING → EXCLUSIVE. Readers can coexist with a RESERVED writer; PENDING prevents new readers while existing readers drain. Hot-journal recovery has a different path and deliberately does not acquire RESERVED. Do not substitute a generic exclusive mutex and claim equivalent behavior.

## Release is a protocol, not a `finally` block

```mermaid
stateDiagram-v2
  [*] --> Active
  Active --> Draining: close, cancel or child exit
  Draining --> Released: admitted I/O settled and release committed
  Draining --> Uncertain: transport or cleanup outcome unknown
  Uncertain --> Fenced: provider session irrevocably retired
  Fenced --> Released: delete locks in serialized retirement
  Released --> [*]
```

### Orderly close

Stop admission for the closing descriptor/owner, settle already admitted operations, then release locks through cleanup that does not use the aborted task signal. Closing any descriptor for an inode releases **all** POSIX locks that owner holds on that inode, even if another descriptor acquired them. Duplicate descriptors and independent opens require tests. Serialize owner mutations across handles, and drain all admitted database, journal, namespace and publication mutations before releasing authority. Serializing lock calls alone is insufficient. A descriptor close does not retire the Python owner: it may legitimately acquire locks again through another descriptor. Tombstone only a retired runtime/channel identity.

Only acknowledge confirmed release. Repeated final cleanup is harmless once new operations are barred. A delayed duplicate unlock during an active owner lifetime is not harmless and must not be replayed. Ordinary contention is `EAGAIN`; a transport failure or unknown commit is an I/O/retirement failure, not contention and not success. Late acquisition or unlock requests cannot undo newer state or resurrect a retired owner. Add lock mutations to the adapter's existing `keepalive: false` operation list, which disables Bun's retry on reset reused POST connections; `request()` itself currently does not replay failures. Verify injected fetch and proxy behavior too. An uncertain mutation immediately poisons the session: no retry and no next operation under that session. All cleanup paths must preserve this, including explicit `releaseLocks`, handle retirement, task cancellation and filesystem destruction.

POSIX has a surprising limitation: an unrelated Python `open()`/`close()` of the same inode can drop SQLite's locks while SQLite still believes it holds them. Do not “fix” this by changing generic POSIX close semantics. Supported usage must prohibit raw access to a live database inside that process, or use a dedicated SQLite VFS/owner with its own connection coordination. The latter is additional scope, not a small bridge change.

### Child death, partition and ambiguous outcomes

Killing a child stops new child instructions, but does not prove that host RPCs or remote writes have finished. The existing `rpc.done` already drains admitted filesystem dispatch promises. Preserve that drain, stop new admission, and distinguish known completion from an HTTP request whose remote outcome is still unknown. The host provider session may outlive the child and keep renewing; do not wait for its lease as the only cleanup mechanism.

Do not introduce an independent owner timeout. Existing writes carry a provider session and handle, not a lock owner; journal handles may never call `setlk`. Expiring only the owner could therefore permit stale journal or database writes after takeover.

For an outcome that cannot be drained or resolved, the conservative fallback is to **retire the entire owning provider session**. In one serialized retirement path, prevent further renewal, revoke handles and pending publication authority, and then remove locks. Every delayed mutation must validate that fence in its final commit transaction. This can fail sibling work sharing that session. The owning shell/task execution already has the real `workspaceMount.fs.destroy()` lifecycle; the sandbox only owns a borrowed quota view. Its `destroy()` closes resources without retiring the provider session.

On uncertain outcome, poison the real provider synchronously at the execution boundary **before** Python cleanup or quota-view cleanup can release individual locks. Invoke provider retirement through a small internal lifecycle hook from the owner. The provider's existing destruction stops admission/renewal, drains pending work and attempts `fuseSessionClose`; extend that serialized server close to delete locks. The outer execution `finally` alone runs too late. If close cannot be confirmed, retain locks server-side and stop renewal until authoritative session expiry. Do not clean up individual locks first.

For callers that only borrow a provider and cannot safely retire its session, there are two honest choices: leave support disabled, or add isolated execution sessions / owner fencing to every relevant I/O path. The latter is a larger change. A local boolean, timer or JavaScript mutex cannot replace the server fence.

If the server is unreachable, keep the outcome uncertain and stop the execution. Do not promise immediate lock release. Server-side lease reclamation eventually restores availability only after irrevocable session retirement. A resumed old client must get a stale-handle/session error, never regain its old authority.

### Renewal versus expiry

Serialize renewal with expiry collection and lock arbitration, or use equivalent transactional row locking with a proved ordering. Renewal either wins before retirement, preserving the old authority, or loses permanently. There must never be an interval where the lock is handed to a new owner but the old session can renew or complete an admitted write.

Audit fast read paths, buffered handles, staged writes, publication, handle reopen and all final mutation commits. Revalidation when a request arrives is insufficient if its effects happen later outside that fence.

## Durability and namespace requirements

Locking protects concurrent access; rollback-journal ordering protects recovery. Both are required for persistent shared databases.

The required order is: create/write rollback journal → make journal bytes and its directory entry durable → overwrite database → sync database → invalidate/delete journal durably → release locks. Exact operations depend on the permitted rollback-journal mode and SQLite's upstream sequence. Never report `fsync` success based only on a queued upload or acknowledged process-local buffer.

Establish the concrete PostgreSQL/blob-store contract. Trace when file bytes, metadata and namespace changes become durable and visible. If existing committed transactions provide the required ordering, declare and test that fact. Otherwise add the missing storage barrier. Do not rename `volatile` to `storage` without evidence. Add directory sync through the provider/adapter/Python bridge, or prove equivalent durable namespace semantics and implement the corresponding bridge behavior. The Python bridge's current sync path assumes a file handle.

Use one canonical database and sidecar namespace. The current service rejects hard links; preserve that restriction. Symlink aliases, mounts, rename, unlink, replacement, overlays and snapshots still need an explicit policy. A lock on the old inode does not stop a new inode being published at the same path.

For initial shared live support, reject unsupported buffered/collaborative, snapshot and overlay paths. Protect participating database/journal bindings from conflicting namespace mutation, or expose live databases only in a storage domain where those mutations and non-SQLite writers are excluded. This admission policy must be enforced by the server or storage boundary, not inferred from a `.db` extension.

The staged-copy SQLite engine and live Python connections must not operate on the same database concurrently until they share this coordination. Conditional publication by itself does not revoke an old retained Python handle. Ordinary POSIX locks are advisory; they do not magically stop a shell overwrite or editor save. Full protection against nonparticipating writers would require additional access policy and is part of the scope decision.

## No-WAL policy

Enforce it in the actual SQLite runtimes, not only in a startup pragma:

- Prefer `SQLITE_OMIT_WAL` in builds we own. Verify the exact Pyodide artifact; if it includes WAL, determine whether its owning build can be changed. This repository does not automatically own that source build.
- Reject enabling WAL, including attached databases, URI/VFS selection, exclusive mode and alternative entrypoints. Setting a default of DELETE alone is insufficient. Check `nolock` and other options that bypass required coordination.
- Reject WAL-format database headers and WAL-bearing input sets before mutation. Do not silently replay, checkpoint, convert headers or delete sidecars. Preserve rejected input bytes.
- Remove/disable WAL import and header restoration from the separate SQLite engine when this policy is applied there. Keep legitimate rollback hot-journal recovery.
- Choose and test supported rollback journal and synchronization modes. `journal_mode=OFF`, `journal_mode=MEMORY` and `synchronous=OFF` cannot carry the proposed crash-durability guarantee; either reject them in the supported mode or explicitly exclude such use from the guarantee. A raw general-purpose Python runtime needs enforcement below an easily bypassed Python wrapper if a hard policy is required.

## Concrete change map

Paths below are repository-relative. New files are proposed, not already implemented.

| Repository / files | Required change |
| --- | --- |
| Poe: `packages/versioned-filesystem/migrations/postgres/<timestamp>_fuse_locks/{up,down}.sql` | Owner/interval/handle-participation state, indices, organization RLS, bounded cleanup and migration compatibility. |
| Poe: `packages/versioned-filesystem/src/request.ts` | Exact lock operation schemas, checked ranges, owner/request IDs, cleanup authorization; reject unknown/malformed fields. |
| Poe: `packages/versioned-filesystem/src/filesystem.ts` | Atomic arbitration; session renewal/expiry ordering; single-delivery mutations and release; stale-I/O fencing; handle/owner lifecycle; namespace policy; real sync contract. Reuse existing sessions and retained inode authority. |
| Poe: `packages/versioned-filesystem/src/database.ts`, `src/postgres.ts`, blob-storage paths | Only if required by the durability audit: express and satisfy persistence barriers. Do not add speculative storage APIs. |
| Poe: `packages/versioned-filesystem/src/collaborative.ts` | Reject incompatible buffered handles; do not forward locks while serving a private buffered image. |
| Poe: `packages/versioned-filesystem-safe-bash/index.ts` | Forward the lock capability, preserve opaque owners, ordered requests and cleanup; expose only complete supported capabilities; directory sync as required. |
| Poe: `services/agent-service/src/workspace-routes.ts`, `workspace-authorization.ts` | Admit exact wire operations. Read-authorized clients need shared locks and cleanup; write locks need writable authority/handles. No cross-session owner spoofing. |
| Poe: `services/agent-service/src/tool-execution/shell/sandbox/filesystem.ts` | Bounded channel-local owner identities, validated lock records, lock RPC and cleanup after cancellation. |
| Poe: `.../sandbox/process-executor.ts`, `sandbox/rpc.ts`, `durable-execution/shell.ts`, `durable-execution/task-executor.ts`, `workspace-client.ts` | Preserve existing RPC drain; poison before local cleanup; wire execution-owned `workspaceMount.fs.destroy()` into uncertain-outcome retirement. A task can share one session among Python executions, so this fallback fails those siblings too. |
| poe-code: `packages/safe-fs/src/python/filesystem.ts`, `native.ts`, `directory.ts` | Preserve POSIX descriptor semantics; owner/inode ordering across handles; cancellation-safe cleanup; directory sync dispatch. Verify all wrappers forward capability without losing identity. |
| poe-code: `packages/safe-fs/src/contracts/fuse.ts` and memory lock tests | Existing API should suffice. Clarify only proven contract gaps; no new public lock-manager abstraction. Retain memory behavior as reference. |
| poe-code: `packages/safe-bash-sqlite-engine/src/sqlite-copy-snapshot.ts`, `sqlite-transaction.ts`, WAL helpers/tests | Enforce no-WAL input policy and coordinate/exclude staged-copy access while live access exists. |
| Pyodide and SQLite build owners; consumer runtime pins | Verify/build no-WAL runtime, qualify exact artifacts, then update pins. Exact external build changes remain a discovery gate. |
| Both repositories' focused tests and Poe sealed-host integration tests | Failure matrix below; exact public package/consumer qualification after implementation. |

This is several coordinated packages plus a server migration and runtime qualification. It is not a two- or three-file production feature. Exact line counts are unknown until the unresolved gates are answered; inventing an estimate would conceal the work.

## Required tests before enabling

Use small deterministic tests with failure injection; a manual QA checklist supplements, rather than replaces, the implementation's automated regression tests.

| Case | Required observation |
| --- | --- |
| Two readers; competing reservations; lock upgrade | Shared readers coexist; one writer reserves; failed upgrade leaves old locks intact; PENDING prevents new readers. |
| Partial unlock, overlapping self-locks, EOF range | Correct interval split/merge; no unrelated owner is affected. |
| Duplicate close and independent descriptor close | All owner/inode locks drop according to POSIX semantics; other owners' locks remain. |
| Close races acquire on another handle | Defined ordering; a delayed request cannot recreate released/retired state. |
| Child killed after server grants lock but before response | Execution does not claim success; tracked work drains or its entire session is fenced before takeover. |
| Lost unlock response | No retry or further operation in that session. If unlock committed, takeover is safe because prior I/O drained before unlock. Otherwise locks remain until confirmed release or session fencing. The uncertain client retires its session. |
| Reset reused POST connection; injected fetch/proxy behavior | Mutating lock request sent once, or stale duplicate rejected before effects. |
| Descriptor close followed by reacquire through another descriptor | Same active owner can acquire again; only runtime/channel retirement creates a tombstone. |
| Lease renewal races expiry/collector | One authority survives; retired session cannot renew. |
| Delayed database write, journal write or staged publication | Rejected after its authority is fenced, including requests admitted earlier. |
| Two service processes, same organization and inode | Same arbitration result; no dependence on a process-local map. |
| Other organization or forged channel/owner IDs | Rejected, with no effect on valid locks. |
| Crash after journal create/sync, during database write, after DB sync, around journal deletion | Reopen yields old or committed transaction, never torn state; `PRAGMA integrity_check` succeeds. |
| Alias, rename, replacement, raw writer, staged-copy/live mixing | One enforced coherent namespace or explicit rejection. |
| Unsupported provider, collaborative handle, overlay, snapshot | No false capability or successful no-op lock. |
| WAL pragma/header/sidecars, attachment, exclusive mode, bypass URI | WAL cannot activate; rejected inputs remain byte-identical. |
| Resource exhaustion | Bounded owner/range/tombstone/handle counts; refusal preserves existing locks. |
| Rolling deployment and rollback | Old clients keep working; new lock clients cannot reach old services that lack the capability. |

## Delivery gates and review slices

1. **Design gate:** approve session-wide failure on uncertain outcomes, verify server durability and decide namespace policy. If these require the broad changes the user wants to avoid, stop before implementation.
2. **Server PR:** additive migration, operations, atomic arbitration, fencing and failure tests. Do not advertise client capability yet.
3. **SafeFS/runtime work:** lifecycle ordering, directory sync and no-WAL artifact qualification. Publish upstream dependencies before changing consumer pins.
4. **Client PR:** adapter/RPC/lifecycle wiring and sealed-host tests, after server rollout supports it. Use capability negotiation for old/new workers and rollback.
5. **Enable only after end-to-end failure tests:** simultaneous independent executions, crash/recovery, stale writer and no-WAL rejection. A green happy-path SQLite insert is insufficient.

No generic locking infrastructure or WAL support is authorized by this document. Implementation and rollout remain a separate decision after review.

## Consultation and unresolved questions

Astra 6.3 reviewed the current source and this artifact. Its review approved the design subject to the incorporated changes: remove replay-result machinery when single delivery is verified; distinguish descriptor close from owner retirement; and order data/journal mutations before release, not merely lock calls. Its material findings incorporated here: renewal bypasses mutation serialization; child death does not imply provider-session death; advisory locks do not protect against replacement; duplicate-close semantics are surprising; directory/storage durability is not established; and the separate SQLite engine currently accepts WAL.

Outstanding before implementation: acceptance and tests for session-wide retirement before local cleanup; durable blob/metadata/namespace ordering; enforcement boundary for non-SQLite writers and journal modes; and ownership/configuration of the pinned Pyodide SQLite build. These are explicit gates, not claims that the missing behavior already exists.
