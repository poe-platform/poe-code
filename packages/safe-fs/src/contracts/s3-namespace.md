# Bounded transactional S3 namespaces

`createS3NamespaceFileSystem(options)` is an explicit alternative to the flat-key
`createS3FuseFileSystem`, exported from `@poe-platform/safe-fs/fs/s3` and the package root.
It returns a native `FuseFileSystem` and stores a complete bounded filesystem namespace in **one dedicated manifest
object**. Directory membership, file bytes and inode generations change together
in a verified conditional PUT. It never lists a bucket prefix or recursively
deletes unrelated S3 keys.

This is a different storage format, not a transparent upgrade or migration of a
flat-key filesystem. Use a new, dedicated object key. Do not mix these operations
with raw overwrites, restored manifests, another implementation or direct editing
of that object. The client, its credentials and the store's conditional-write
guarantees are trusted host inputs. The adapter is not a sandbox for host code.

```typescript
import { createS3NamespaceFileSystem } from '@poe-platform/safe-fs/fs/s3';

const fs = await createS3NamespaceFileSystem({
  client: verifiedS3Transport,
  bucket: 'application-workspaces',
  key: 'isolated-workspace/namespace.json',
  maxBytes: 1024 * 1024,
});
```

The transport must advertise `conditionalPut: true`, `streamingRead: true` and
implement `getObjectStream`. The operator must independently verify that the
actual service atomically enforces `If-Match` and `If-None-Match: *` under
concurrent writes. An advertised capability alone does not qualify a service.
Missing enforcement or streaming support is refused before namespace I/O.
Creation uses `If-None-Match: *`; an existing manifest is parsed and bounded.
Replacing its identity or removing it after initialization fails closed.

## Options and limits

No product environment variables are read. All options are explicit:

| Option | Default / meaning |
| --- | --- |
| `client` | Required S3 transport, including explicit authentication and endpoint policy. |
| `bucket` | Required nonempty bucket name. |
| `key` | Required nonempty dedicated manifest object key. |
| `maxBytes` | Unlimited; optional positive safe integer for committed file-content bytes. |
| `maxEntries` | Unlimited; optional positive safe integer for committed nodes including root. |
| `maxManifestBytes` | Unlimited; optional positive safe integer for serialized reads and writes. Streaming structure and graph-allocation admission precede JSON parsing; a conservative encoding bound precedes serialization. |
| `maxAttempts` | Unlimited; optional positive safe integer for conditional commit attempts. Exhaustion returns `EAGAIN`, never an unconditional overwrite. |
| `maxOpenFiles` | Unlimited; shared file-handle admission for this adapter instance. |
| `maxFileBytes` | Unlimited; file-size ceiling for reads and mutations, also subject to an explicit namespace byte quota. |
| `chunkBytes` | 65,536; read chunk and publication staging page size, positive safe integer. |
| `maxStagedBytes` | Unlimited; shared atomic-publication page budget, held until commit settles. |
| `maxStagedPages` | Unlimited; shared atomic-publication page-count bound. |

All resource limits accept explicit `Infinity`; `chunkBytes` must be finite.
Supplied bounds are validated before initialization. Ordinary inode writes commit
immediately; staging budgets apply to `publish` producers. Namespace limits count
committed bytes/entries, not total process RSS. Reads, encoding and retained
unlinked inodes also consume bounded host memory. Every mutation reads and
conditionally replaces the manifest: this is intended for bounded workspaces,
not large buckets or a substitute for a scalable transactional storage service.
Different clients must agree on the namespace's operational limits.

Manifest reads accept only the fixed namespace/node/byte-array grammar, reject
duplicate fields and unexpected nesting, and count entries and content elements
while streaming. Before parsing the complete JSON, graph storage is conservatively
charged against four times `maxManifestBytes` (including array growth and validation
tables); exceeding this admission estimate returns `EFBIG`. This estimate is not
a process-RSS guarantee. Explicit content and entry quotas return `ENOSPC` as soon
as streaming admission exceeds them. Configure `maxManifestBytes` to bound
serialized manifests, accounting for both encoded and expanded storage.

## Filesystem and cleanup semantics

Directories are explicit. Files support binary reads, ordinary/exclusive writes,
append, rename, retained handles and conditional atomic publication. Each native
mutation changes the manifest in one CAS transaction. The shared pathname helpers
walk retained inodes; multi-operation conveniences such as recursive mkdir and
whole-file writes can expose completed prefixes. Use `publish(parent, name,
source, { expected })` for atomic replacement. It stages the source before checking
the revision at commit; a stale publication cannot replace a competing entry.

`lookup` returns a retained inode and revision in `entry.attr.revision`. Pass that
revision to conditional removal or publication; `expected: null` requires an absent
publication target. `prepareTreeCleanup` retains authority for an owned subtree
across content changes, while refusing a replacement entry or parent. Ordinary
`unlink` and recursive removal do not create trash entries.

Inode numbers are durable within the manifest, but tokens and revisions belong to
the adapter instance that issued them. Cross-view comparisons without authoritative
evidence remain unknown. Release file and directory handles, forget lookup tokens,
and destroy the filesystem when finished. Cleanup leases remain independently
usable after destruction.

Open handles follow their retained inode. Unlink or atomic replacement preserves
the old inode for existing handles; writes through those handles cannot affect a
replacement pathname. Conditional publication preserves old readers by allocating
a fresh inode unless `preserveIdentity` is explicitly requested. Ordinary writes
update the inode immediately and are visible to its other handles. Manifest I/O
preserves cancellation reasons, and acknowledged mutations return their receipts
even if cancellation arrives after commit.

Symlinks, hardlinks, enforced POSIX modes, timestamp setters and ZIP staging are
not advertised. Modes and times are namespace metadata, not OS permissions.
Readonly, quota and mount composition retain their own policies; the Python
bridge selects tree cleanup only when the effective directory exposes it.
The ordinary flat-key S3 and stock WebDAV adapters remain unable to provide
authoritative whole-tree removal and must continue refusing that operation.

## Real service acceptance

The maintained opt-in test is
`packages/safe-bash/tests/integration/python-s3-namespace.test.mjs`. It requires a
fresh installed public consumer and an already-qualified Docker Python image,
plus an explicitly configured S3 test service and disposable bucket. It verifies
exclusive creation and concurrent conditional writes before testing real Python
binary files, normal/exceptional temporary-directory cleanup, replacement races,
readonly/quota/mount boundaries and cancellation before publication.

Test-only environment variables are `SAFE_BASH_PUBLIC_CONSUMER_ROOT`,
`SAFE_BASH_DOCKER_IMAGE`, `SAFE_BASH_DOCKER_SOCKET`,
`SAFE_BASH_S3_NAMESPACE_ENDPOINT`, `SAFE_BASH_S3_NAMESPACE_BUCKET`,
`SAFE_BASH_S3_NAMESPACE_ACCESS_KEY_ID` and
`SAFE_BASH_S3_NAMESPACE_SECRET_ACCESS_KEY`. Test keys are UUID-scoped and removed
individually. No bucket or prefix cleanup is performed. Unencrypted HTTP is
admitted only for an explicit loopback test endpoint. Local service acceptance
does not automatically qualify a different S3 vendor or deployment topology.
