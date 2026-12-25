# SafeFS

Let an agent work with the files your application owns, wherever those files are stored. SafeFS gives scripts the same file operations over memory, a rooted host directory, GitHub, S3, or WebDAV, and lets you combine those sources into one workspace.

Use it to give an investigation a read-only repository plus writable scratch, or to run a file workflow against remote storage without first copying everything onto the host. SafeJS and Safe Bash consume the same filesystem, so the scripts do not need a separate storage integration for each tool.

You choose the granted views, mounts, and quotas. Backends have different guarantees: optional operations can reject, and an in-memory backend still keeps file contents in RAM.

```mermaid
flowchart LR
    Repo["Read-only repository"] --> Workspace["One workspace chosen by the host"]
    Scratch["Writable scratch or remote storage"] --> Workspace
    Workspace --> JS["JavaScript reads and edits files"]
    Workspace --> Shell["Shell commands use those same files"]
```

## Quickstart

```sh
npm install @poe-platform/safe-fs
```

```ts
import {
  createMemoryFuseFileSystem,
  createNodeFsBridge,
  mkdirFusePath,
  readFuseFile,
  writeFuseFile
} from "@poe-platform/safe-fs";

const storage = createMemoryFuseFileSystem();
try {
  await mkdirFusePath(storage, "/work");
  await writeFuseFile(storage, "/work/note.txt", new TextEncoder().encode("hello"));
  console.log(new TextDecoder().decode(await readFuseFile(storage, "/work/note.txt")));

  const fs = createNodeFsBridge(storage, { cwd: "/work" });
  await fs.appendFile("note.txt", " world", "utf8");
  console.log(await fs.readFile("note.txt", "utf8"));
} finally {
  await storage.destroy();
}
```

Output: `hello`, then `hello world`. The memory backend does not touch host files.
Its optional `metadataRevision` token lets callers reuse pathname metadata while
the token remains unchanged; writes, renames and metadata changes invalidate it.
Providers without a token require fresh metadata reads.
MemoryFS also supports ordinary rollback-journal SQLite files through the Python
JSPI adapter, with shared readers and conflicting writers returning `SQLITE_BUSY`.
Locks follow the underlying file across links, renames, mounts and invocation
scopes, and are released on close or cancellation cleanup. Other providers must
supply locking explicitly; WAL/shared-memory locking is not supported.
Raw operations exchange `Uint8Array` values and bigint offsets. The Node bridge
adds strings, encodings, `Buffer` results, and stat predicates. Its `cwd` is both
the relative-path base and default confinement boundary; `{ cwd: "/work", root: "/" }`
explicitly grants the complete provider namespace.

## Choose your storage

| Backend or wrapper                                    | Use it for                                                              |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `createMemoryFuseFileSystem(options?)`                | Isolated files with links, permissions, timestamps, and optional quotas |
| `createReadOnlyMemoryFuseFileSystem(files)`           | Trusted immutable buffers, borrowed until destruction without copying   |
| `openRealFuseFileSystem(root)`                        | Retained native access beneath an existing absolute host directory      |
| `openGithubFuseFileSystem(options)`                   | Read a repository at one resolved commit without cloning                |
| `openGithubNamespaceFuseFileSystem(options)`          | Discover repositories through a shared host commit resolver             |
| `createS3FuseFileSystem({ transport, bucket, ... })`  | Bucket/prefix storage with explicit transport capabilities              |
| `createWebDavFuseFileSystem({ baseUrl, fetch, ... })` | A remote WebDAV namespace                                               |
| `createReadOnlyFuseFileSystem(core)`                  | Refuse mutation through a view                                          |
| `createMountFuseFileSystem(routes)`                   | Combine explicit `{ path, core, readOnly }` routes                      |
| `createOverlayFuseFileSystem({ upper, lower })`       | Copy-on-write storage with whiteouts                                    |
| `createQuotaFuseFileSystem(core, limits)`             | Limit bytes, file sizes, open handles, and traversal                    |

Transports and credentials are explicit application inputs. Native host storage
and kernel mounting require the packaged native addon and are unavailable in
browsers and Workers. Portable exports do not fall back to host storage or OPFS.

## Read a GitHub repository

```ts
import { openGithubFuseFileSystem } from "@poe-platform/safe-fs/fs/github";
import { readFuseFile } from "@poe-platform/safe-fs/core";

// managedGithubFetch supplies authentication, retries, and network policy.
const repo = await openGithubFuseFileSystem({
  owner: "your-org",
  repo: "your-project",
  ref: "main",
  fetch: managedGithubFetch
});
try {
  const bytes = await readFuseFile(repo, "/README.md");
  console.log(repo.commit.sha, new TextDecoder().decode(bytes));
} finally {
  await repo.destroy();
}
```

The view resolves a branch or tag once and retains that commit. Directory listings
fetch trees without downloading blobs; the first file read downloads the complete
blob into a bounded cache. The provider refuses writes. Symlinks stay within the
repository, submodules cannot be entered, and LFS pointers remain ordinary bytes.

For multiple repositories, `openGithubNamespaceFuseFileSystem` exposes flat
`owner--repo` directories and accepts a trusted `resolveCommit` callback. Nothing
is excluded by default; optional stable exclusion predicates hide whole subtrees.
The host owns authentication, rate-limit waits, retries, and transport deadlines.
Default limits include 16 MiB per decoded blob, 32 MiB combined tree/blob cache,
and eight concurrent requests. Temporary response parsing adds memory beyond
the cache; configure `limits` for your workload.

## Operations and ownership

| Task                            | API                                                               |
| ------------------------------- | ----------------------------------------------------------------- |
| Read or write bytes             | `readFuseFile`, `readFuseFileStream`, `writeFuseFile`             |
| Inspect a path or directory     | `statFusePath`, `readFuseDirectory`, `iterateFuseDirectory`       |
| Create, rename, or remove paths | `mkdirFusePath`, `renameFusePath`, `removeFusePath`               |
| Retain a lookup                 | `resolveFusePath`; release with `forget()`                        |
| Retain an open file             | `openFuseFile`; release with `release()`                          |
| Allocate private scratch        | `createAnonymous`; no directory entry                             |
| Publish checked output          | `publish`; optional `publishBatch` for atomic regular-file groups |
| Confine an invocation           | `scopeFuseFileSystem`                                             |

Reads use bounded windows. `readFuseFileStream` defaults to 64 KiB, preserves
backpressure, and retires its handle on completion, failure, cancellation, or early
return. Its chunks are borrowed until the iterator advances. Whole-file reads of
open-ended inputs require a finite `maxBytes`.

Destroy owned views and backends when finished. Borrowed wrappers do not transfer
ownership of their backing storage. Ordinary operations accept cancellation;
cleanup remains available after cancellation. Matching SafeFS, SafeJS, and Safe
Bash releases share types and runtime constructors; keep factories and errors in
the same import family.

Descriptor projections can supply `backing: { fs, ino }` to compare a retained
file with its ordinary pathname or another filesystem view using `sameInode`.
Renaming or replacing the pathname does not change the retained identity. Keep
the borrowed inode live while the descriptor source is in use. Sources without
this proof retain their synthetic identity; metadata alone never proves equality.
To borrow a host descriptor directly, return `null` from the descriptor table’s
`get(fd)`. The view retains its host lookup, preserves inode identity through
rebinding, and releases the lookup with the caller’s reference. Return `undefined`
to hide an endpoint.

## Options

Limits are explicit: memory backends accept byte and metadata quotas; quota views
accept `maxBytes`, `maxFileBytes`, `maxOpenFiles`, `maxScanEntries`, and
`maxScanDepth`. Optional operations and guarantees can fail with `ENOTSUP`; inspect
the selected resource's capabilities instead of assuming every backend supports
every operation. `openFuseFile` accepts `ioFlags` such as
`new Set(["noatime", "nonblock"])`; flags apply to the retained handle before
truncation or transfer. `directory` and `nolinks` guard the selected inode.
Memory storage supports the flags without a disk cache; native `direct`, `cio`,
and `noatime` depend on operating-system support. Native direct I/O requires
aligned offsets and transfer sizes. `nocache` requests advisory cache eviction,
not durable storage.

- **Host storage:** retained native descriptors keep file identity, but metadata
  observations cannot prove the absence of external writes. Atomic conditional
  publication and ancestor guards are unsupported. Use `/` only when granting
  the complete host namespace is intended.
- **S3:** rename copies then deletes and can leave partial progress. Set
  `allowNonAtomicRename: false` to reject it. Advertise `orderedList` only when the
  transport guarantees combined key/prefix pagination in UTF-8 byte order.
- **WebDAV:** each mount caches directory listings and child attributes for one second.
  Writes and renames clear the cache. External changes may take a second to appear.
  Parent access checks and file contents stay uncached. A stale content validator
  returns `EAGAIN` and clears the cache for a retry. Strict empty-directory removal needs a qualified binding. Range
  reads validate returned offsets and revisions; servers ignoring ranges require
  streaming and discarding the prefix within the full response limit.
- **Publication:** supported atomic publication stages input before checking and
  committing. Ordinary streaming writes can leave partial bytes on failure.
- **Node bridges:** synchronous APIs, callbacks, watchers, and Node file-handle
  objects are outside the bridge interface.

`mountFuseFileSystem(core, mountpoint)` optionally exposes a core through kernel
FUSE. It requires supported native tooling and matching libfuse headers/runtime.
Synchronous requests from the JavaScript thread serving the mount fail with
`ENOTSUP`, including nested descent by Node's recursive `fs.promises.opendir`.
Run recursive traversal in another process or use a separate serving thread;
keep the serving thread responsive.

## Working storage

`@poe-platform/safe-fs/storage` exports `PagedStorage`, `PagedStorageCache`, and
`IntegerTable` for temporary working data. Supply `{ fs, cwd, env, signal }`;
scratch uses anonymous handles in `env.TMPDIR` or `cwd` and requires backend
`createAnonymous` support. Call `close()` on every outcome.

The default page-cache budget is `defaultStorageCacheBytes` (currently 8 MiB),
allocated lazily in 16 KiB pages. Share one `PagedStorageCache` across stores to
bound their aggregate resident pages. Integer-table entry caches are separate.

A shared `memoryBudget: { reserve(bytes) { return release; } }` admits working
allocations before use. With a budget, omitted capacities become one page and one
integer-table entry so data can spill. Returned buffers transfer to the caller;
filesystem backing and runtime overhead remain outside this allowance. Use an
external backend when spilled files must leave process memory.

## Entry points

| Import                            | Use                                                                |
| --------------------------------- | ------------------------------------------------------------------ |
| `@poe-platform/safe-fs`           | Full Node API; portable selection under browser/workerd conditions |
| `@poe-platform/safe-fs/core`      | Portable backends, inode helpers, codecs, types, and errors        |
| `@poe-platform/safe-fs/node`      | Native host storage, Node bridge, and kernel mounting              |
| `@poe-platform/safe-fs/fs/*`      | Individual backends, including `github`, `s3`, and `s3/http`       |
| `@poe-platform/safe-fs/contracts` | Filesystem, byte-source, path, and error contracts                 |
| `@poe-platform/safe-fs/storage`   | Caller-backed pages and integer tables                             |

See the [filesystem contract](src/contracts/filesystem.md) for resource-specific
identity, atomicity, readiness, and durability guarantees.
