# safe-fs

An asynchronous inode filesystem for memory, rooted host directories, S3, and WebDAV, with mounts, copy-on-write overlays, quotas, and Node-style bridges. SafeJS and Safe Bash use the same `FuseFileSystem` contract. Files and directories remain attached to retained inodes across rename, replacement, and unlink.

The `browser` and `workerd` export conditions select portable backends without Node globals. Supply transports explicitly for remote storage. `posixPath` provides portable POSIX path utilities; `resolve` and `relative` use `/` as their working directory.

The `storage` subpath exposes `PagedStorage` and `IntegerTable` for temporary
working data. Supply `{fs, cwd, env, signal}` and an optional page-cache count
(defaults to `defaultStorageCacheBytes`, currently 8 MiB, in 16 KiB pages). `fs` is an inode filesystem; scratch data uses
anonymous retained read/write handles in the storage domain of `env.TMPDIR` or
`cwd`, with cleanup through `close()`. Providers must support `createAnonymous`;
there is no host fallback. Use an
external backend for large data because memory filesystems retain spilled bytes.
To bound aggregate pages across multiple live stores, pass the same
`new PagedStorageCache(16)` as the third argument to each `PagedStorage` constructor.
Omit the count with `new PagedStorageCache()` to share the default byte budget,
or use `new PagedStorageCache(undefined, 65536)` for the same budget in 64 KiB
pages. Capacity rounds down to whole pages and allocates lazily.
The explicit 16-page example shares a 256 KiB resident-page budget; `cache.residentBytes` reports current
page retention. Eviction uses each store's filesystem, and each store still owns
its `close()` cleanup. Use `new PagedStorageCache(16, 65536)` to coalesce scratch
I/O into 64 KiB pages within a 1 MiB budget, for example with object-backed files.
Page sizes must be multiples of 16 KiB, up to 1 MiB; individual `read()` calls
remain limited to 16 KiB. The budget excludes caller buffers and backend storage.
Call `await storage.prepare()` to acquire the anonymous backing handle before
processing input. Scratch acquisition never adds a directory entry.
`IntegerTable.entries()` replays records in unsigned key order with a fixed
16-level node stack and batches of at most 128 records. It accepts zero-filled
caller storage with `allocate`, `read` and `write`; mutation during traversal
is rejected. Branch pointers use a separate fixed 128-entry cache.

Pass a shared `memoryBudget: { reserve(bytes) { return release; } }` in the
storage context to admit working memory before allocation. Each store reserves
its page-cache capacity on first use; reads additionally reserve their result
and backend response buffers. With a budget, omitted cache counts use one page
and one integer-table entry so larger data can spill. Integer tables reserve
128 bytes per cache entry plus 12 KiB for branch, traversal and output state,
held by their backing store until `close()`. Custom table backings can forward
`memoryBudget` and `retainMemory` from their owning `PagedStorage`. Returned
buffers transfer to the caller; filesystem backing and runtime overhead are
outside this cooperative allowance. Always close stores on failure or cancellation.

## Quickstart

```sh
npm install @poe-platform/safe-fs
```

```ts
import {
  createMemoryFuseFileSystem, createNodeFsBridge,
  mkdirFusePath, readFuseFile, writeFuseFile,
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

Output: `hello`, then `hello world`. Nothing touches the host filesystem. Raw operations exchange `Uint8Array` values and bigint offsets. The Node bridge adds strings, encodings, `Buffer` results, and stat predicates. Its `cwd` is the relative-path base and the default confinement boundary; `{ cwd: "/work", root: "/" }` explicitly grants the complete provider namespace.

For host storage, use `await openRealFuseFileSystem("/absolute/existing/directory")`. Virtual `/` maps to that existing directory. The provider uses retained native descriptors; it does not reopen an inode's former pathname. It requires the packaged native addon and is unavailable in browsers and Workers. Use `/` as the host root only for trusted access to the complete host namespace. Host conditional publication and atomic ancestor guards are unsupported; commands requiring them reject before mutation. Host revisions track writes through the session and observed metadata changes. They cannot detect external writes that preserve the metadata tuple. Guarded `getattr` rejects known stale receipts with `EAGAIN` and matching observations with `ENOTSUP`; ordinary metadata reads remain available.

`mountFuseFileSystem(core, mountpoint)` exposes an existing core through the optional kernel FUSE binding. Native real-file operations use dedicated workers, so concurrent asynchronous Node clients in the mounting process can fill the libuv pool without blocking backend progress. Kernel mounting requires platform support and an available FUSE device. Linux builds require libfuse3 development headers; `SAFE_FS_FUSE_HEADERS` selects an explicit header directory, which the native builder hashes and verifies. The runtime must match the headers' major and minor version: builds with headers before 3.17 use `libfuse3.so.3`, and 3.17+ builds use `libfuse3.so.4` with the versioned session API. After changing libfuse versions, rebuild with the installed development headers; incompatible or missing runtimes fail with `ENOTSUP`. Retained kernel descriptors, including metadata-only `O_PATH` descriptors, keep their original backing metadata across overlay copy-up; fresh pathname lookups see the copied upper file. Kernel directory replies use bounded pages and retained directory cookies; concurrent namespace changes can shift entries or invalidate a resumed position.

Kernel requests issued synchronously by the JavaScript thread serving that mount fail immediately with `ENOTSUP`: that thread cannot serve a request while waiting for its reply. This includes Node's **async** `fs.promises.opendir(path, { recursive: true })` iterator, whose nested descent uses synchronous filesystem calls. Nonrecursive async `opendir` and async file reads remain supported. Run recursive traversal in a separate client process while the mounting process stays responsive:

```js
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// mountpoint belongs to an already-mounted core in this process.
const { stdout } = await promisify(execFile)(process.execPath, [
  "--input-type=module", "-e", `
    import { opendir } from "node:fs/promises";
    import { join } from "node:path";
    for await (const entry of await opendir(process.argv[1], { recursive: true }))
      console.log(join(entry.parentPath, entry.name));
  `, mountpoint,
]);
```

The refusal is specific to the serving thread, not the whole process. A mount served by a worker thread can serve synchronous requests from another thread. Do not synchronously wait for an external client in the serving thread; use asynchronous process APIs as above. The native qualification workflow exercises recursive traversal and cleanup on Node 22 and current Node with an external watchdog.

Run kernel conformance with `npm run test:kernel-fuse --workspace=@poe-code/safe-fs` after building the native addon. The runner requires Linux, an accessible `/dev/fuse`, `/usr/bin/fusermount3`, a C compiler, Python 3, and matching libfuse headers/runtime. Scratch defaults to the checkout's `out`; set `TMPDIR` to an executable, writable Linux-native filesystem (for example ext4, XFS, or tmpfs) when the checkout is on a VM host share. Host-shared filesystems such as virtiofs or 9p are not qualified for retained-descriptor and permission checks. Run without effective `CAP_DAC_OVERRIDE` or `CAP_DAC_READ_SEARCH`: ordinary unprivileged credentials work; root must drop both capabilities so permission revocation can return `EACCES`. Missing native support, incompatible scratch semantics, or permission-bypassing credentials are environment failures, not conformance passes.

Node test filters pass through the maintained runner, for example `npm run test:kernel-fuse --workspace=@poe-code/safe-fs -- --test-name-pattern=lifetime`. A filtered run verifies only its selected cases. Each completed top-level test renews a 30-second progress watchdog; diagnostics alone do not renew it. Individual test deadlines remain in force. A stall, failed test, or interruption fails the command, which aborts owned FUSE connections, kills owned test processes, and removes owned mounts and scratch.

Optional `getxattr`/`listxattr` inspect inode metadata, and `ioctl(ino, fh, operation, input)` dispatches a named virtual control through a retained handle. Scoped, mount, device, and overlay views forward them. Controls may have external effects even on a read-only mount; this is not a native Linux ioctl API.

## Entry points and shared identity

| Import | Use |
| --- | --- |
| `@poe-platform/safe-fs` | Full Node API; selects the portable core under browser and Workerd conditions. |
| `@poe-platform/safe-fs/core` | Portable backends, native inode helpers, codecs, types, and errors. |
| `@poe-platform/safe-fs/node` | Native host storage, Node bridge, and kernel mounting; unavailable in browsers. |
| `@poe-platform/safe-fs/fs/*` | Individual backends: memory, readonly, mount, overlay, quota, github, webdav, real, s3, and s3/http. |
| `@poe-platform/safe-fs/contracts` | Filesystem, byte-source, path, and error contracts. |

```ts
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-platform/safe-fs/core";
const fs: FuseFileSystem = createMemoryFuseFileSystem();
await fs.destroy();
```

Matching SafeJS and Safe Bash releases share these types and runtime constructors. Keep factories, shells, and errors in one import family. `toFsError` can normalize foreign filesystem errors while preserving their cause; cancellation reasons must retain their original identity.

`compareFuseInodes(leftFs, leftIno, rightFs, rightIno, options)` returns `true`, `false`, or `undefined` when identity is unproven. References must remain live in their owning view. Independent remote cores can return `undefined` even for the same resource. Paths, copied stats, and diagnostic inode numbers do not grant authority.

Trusted adapters can register live ownership with `registerFuseIdentity(core, resolver)` from `/core`. The resolver must validate the retained inode and return stable private `{ domain, node }` tokens. Use `isolated: true` only for storage that cannot alias another domain. Wrappers can forward a backing provider’s validated identity with `resolveFuseIdentity(backing, ino, options)` from `/runtime-core`.

## Supported operations

| Operation | Interface |
| --- | --- |
| Resolve and retain a path | `resolveFusePath`; call the returned `forget()` when finished |
| Open or create a retained file | `openFuseFile`; call the returned `release()` when finished |
| Read or write bytes | `readFuseFile`, `readFuseFileStream`, `writeFuseFile`; async iterable writes preserve backpressure |
| Inspect entries | `statFusePath`, `readFuseDirectory`, `iterateFuseDirectory`, `realpathFusePath`, `accessFusePath` |
| Change the namespace | `mkdirFusePath`, `removeFusePath`, `rmdirFusePath`, `renameFusePath`, `linkFusePath`, `symlinkFusePath` |
| Change retained metadata or length | `setattr`, or `setattrFusePath`; size and timestamps are bigint |
| Work directly with directories | `opendir`, paged `readdir`, `releasedir`; names are byte arrays |
| Allocate private scratch | `createAnonymous`; one inode and read/write handle, with no directory entry |
| Publish checked output | `publish` with an expected revision, optional backup, companion removals, or identity preservation; optional `publishBatch` commits regular files together |
| Confine an invocation | `scopeFuseFileSystem` with cancellation, operation charging, and optional retained writable roots |
| Explicit trash | `trashPut`, `trashList`, `trashRestore` where supported; ordinary removal never uses trash |

Optional operations may reject with `ENOTSUP`. Admission fields on `FuseStat` and per-handle `fileInfo` describe the selected resource; a method alone does not promise every requested behavior. Readonly, quota, mount, and invocation policies remain enforced by their native views.

Native host storage cannot certify unchanged content from stat timestamps. `getattr(ino, fh, { expected })` rejects a detected stale receipt with `EAGAIN` and an otherwise matching receipt with `ENOTSUP`, including fresh receipts, aliases, and retained unlinked handles. Ordinary `getattr` remains available. A matching native revision token is not proof that content stayed unchanged, including writes made outside the adapter.

Reads use bounded windows and distinguish seekable files from sequential inputs. `readFuseFileStream` defaults to a 64 KiB window and releases the handle and lookup on EOF, failure, cancellation, or early return. Returning the iterator interrupts pending reads. Chunks are borrowed until the iterator advances. Whole-file reads of open-ended inputs require a finite `maxBytes`.

`createDeviceFuseFileSystem(fs)` overlays `/dev/null`, `/dev/zero`, `/dev/random`, and `/dev/urandom`. Without a backing core it represents the device directory itself. Generated reads use bounded chunks and cooperative cancellation. Null and zero accept discarded writes; random devices reject writes. Device I/O does not publish ordinary backing files.

`PythonStatTranslator` supplies stable guest inode/device numbers from retained FUSE metadata and preserves reported character-device numbers for native libraries that inspect `/dev/urandom`. Python files and directory cursors share open-handle admission, retain access modes, and drain admitted work during release. Anonymous Python temporary files use `createAnonymous` without named staging.

`createObjectPublicationFuseFileSystem(store)` supplies private writes over immutable generations. Optional `store.createStaging` spills working pages to backend storage. Flush and normal release publish conditionally; readers retain old generations. Discarded release and provider destruction retire unpublished changes. See the [object publication contract](src/contracts/object-publication.md) and [conditional publication contract](src/contracts/conditional-publication.md).

Backends that buffer writes without atomic comparison report `fileInfo().publication: "staged"`. Their reads retain the acquired generation, and writes—including truncation—stay private until flush or normal release. Discard abandons unpublished changes. This profile does not grant atomic publication or guarded mutation support.

| Backend or wrapper | Use it for |
| --- | --- |
| `createMemoryFuseFileSystem(options?)` | Isolated storage with links, permissions, exact timestamps, and configurable storage/metadata quotas |
| `openRealFuseFileSystem(root)` | Retained native access beneath an existing host directory |
| `createS3FuseFileSystem({ transport, bucket, ... })` | Bucket/prefix storage with lazy listings and explicit transport capabilities |
| `createWebDavFuseFileSystem({ baseUrl, fetch, ... })` | A remote WebDAV namespace |
| `createReadOnlyFuseFileSystem(core)` | A view that refuses mutation |
| `createMountFuseFileSystem(routes)` | Routes such as `[{ path: "/", core, readOnly: false }]`; nested mounts preserve boundaries |
| `createOverlayFuseFileSystem({ upper, lower })` | Native copy-up and whiteouts while preserving lower bytes |
| `createQuotaFuseFileSystem(core, limits)` | Logical-byte, file-size, handle, and traversal limits, including retained unlinked storage |

The Node bridge offers a promises-shaped subset including `cp` and `mkdtemp`. Buffer pathnames must be valid UTF-8; non-UTF-8 paths fail with `ENOTSUP` before filesystem traversal or mutation. Use the raw `BytePath` APIs for arbitrary pathname bytes on providers that support them. The portable `createFsBridge` requires a caller-supplied text codec and returns `Uint8Array`. Both use the native core and refuse unsupported behavior without host fallback.

## Write an adapter

Implement [`FuseFileSystem`](src/contracts/fuse.ts), including retained lookup references, independent file/directory handles, bounded reads, cancellation, and cleanup. Optional mutations operate on retained inodes. Never reconstruct authority from a displayed path or implement atomic comparison with a separate lookup and write.

Configuration adapters validate options and return a native core. For example, a catalog can populate memory and expose a readonly view:

```ts
import {
  createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, readFuseFile, writeFuseFile,
} from "@poe-platform/safe-fs/core";

const storage = createMemoryFuseFileSystem();
await writeFuseFile(storage, "/welcome.txt", new TextEncoder().encode("Hello from the catalog"));
const catalog = createReadOnlyFuseFileSystem(storage);
try {
  console.log(new TextDecoder().decode(await readFuseFile(catalog, "/welcome.txt")));
} finally {
  await catalog.destroy();
  await storage.destroy();
}
```

`createFileSystem(config, { registry })` validates before calling a registered factory. The portable registry includes memory; the Node registry also includes real storage. Extensions cannot replace built-ins. A directly supplied registry can provide an explicit allowlist. Configuration names never load arbitrary modules.

## Options

Transports and credentials are explicit. No automatic `.env` loading or implicit credentials are used.

### Local storage, composition, and bridges

| API | Options and defaults |
| --- | --- |
| Memory | Optional `maxFileBytes`, `maxRetainedBytes`, `maxMetadataUnits`, `maxBytes`, `maxPathBytes`, `maxPathComponents`; omitted limits are unlimited |
| Real | An existing absolute host root and optional acquisition signal |
| Mount | Explicit `{ path, core, readOnly }` routes, including a `/` route |
| Overlay | `upper`, `lower`, optional `maxBufferBytes` total transfer admission; it is not a working-memory guarantee |
| Quota | Optional `maxBytes`, `maxFileBytes`, `maxOpenFiles`, `maxScanEntries`, `maxScanDepth` |
| Bridges | `cwd` defaults to `/`; optional `root`, `signal`, and `readFileMaxBytes`; portable bridges require `codec` |

### Per-operation options

Every ordinary operation accepts an optional signal. Cleanup remains available after cancellation.

| Helper | Options |
| --- | --- |
| `readFuseFile` | `maxBytes` and optional final-symlink refusal |
| `readFuseFileStream` | `start`, `endExclusive`, `chunkSize`, `maxBytes`; positioned starts require seekable input |
| `readFuseDirectory`, `iterateFuseDirectory` | `maxEntries`; overflow rejects rather than truncating |
| `openFuseFile` | `flag`: `r`, `w`, `wx`, `a`, or `ax`; optional access, mode, no-follow, synchronization, and cleanup admission |
| `writeFuseFile` | Byte array or async iterable, creation/access controls, and optional flush; normal writes may leave settled partial bytes on failure |
| `mkdirFusePath` | `recursive`, `mode`, and exact-mode admission |
| `removeFusePath` | `recursive`, `force`; ordinary deletion, independent of trash |
| `setattrFusePath` | Supported mode/owner fields, bigint size, and nanosecond timestamps |

Atomic `publish` consumes input privately before comparing and committing. Lazy sources may create, write, and remove scratch files or publish sidecars through the same quota view; pending output growth remains charged, and admission is refreshed after intervening mutations. Source failure, cancellation before commit, or a stale revision preserves the destination. Successful replacement leaves existing readers on their retained inode; `preserveIdentity` requires explicit backend support. Optional `publishBatch` stages and commits multiple regular files together; unsupported storage routes refuse before consuming input. An unsupported host cannot emulate this with rename. See the [native contract](src/contracts/filesystem.md).

Overlay directories report `nlink: 1n` to signal an unknown subdirectory count, so traversal tools enumerate all visible children. Backing counts of zero for removed directories are preserved. Unlinking a lower-layer file updates its visible hardlink count and ctime across aliases and retained handles without changing the lower layer.

Overlay transfers use bounded chunks and native private storage. The upper must implement the required native acquisition, mutation, and publication guarantees. Memory stores retain payload bytes in RAM; real host and ordinary S3/WebDAV cores do not provide atomic conditional publication. A remote spill backend must supply its actual guarantees and maintain backpressure.

`collectBytes(source, { maxBytes, maxMemoryBytes, signal })` collects into an owned growing buffer. Limits default to unlimited; memory accounting includes input backing buffers and overlapping growth allocations. Results may retain spare capacity. These limits do not bound caller buffers, parsers, decoded strings, or other concurrent work.

<details>
<summary>S3 filesystem and HTTP transport options</summary>

`createS3FuseFileSystem` requires `transport` and `bucket`. A transport supplies `headObject`, `getObject`, `putObject`, `deleteObject`, `copyObject`, and `listObjectsV2`; see the [transport interface](src/fs/s3/transport.ts).

`createS3NamespaceFileSystem` resource limits (`maxBytes`, `maxEntries`,
`maxManifestBytes`, `maxAttempts`, and inherited descriptor limits) are unlimited
when omitted or set to `Infinity`; positive safe integers enable finite limits.
Namespace paths have no implicit length cap; configured manifest budgets still apply.

`createS3Transport(client, capabilities?)` wraps a compatible client with explicit `streamingRead`, `streamingWrite`, `conditionalPut`, `conditionalCopy`, `conditionalDelete`, and `orderedList` flags (all absent by default). Direct transport requests accept an optional `abortSignal`.

Set `orderedList` only when the provider guarantees that `Contents` keys and `CommonPrefixes` together paginate in UTF-8 byte order. Ordered listings need collision probes only for file prefixes beyond the current page; other transports retain per-entry checks for multi-page directories. Backend pages use `pageSize` independently of consumer batch sizes, and only the current response page is retained. The mock advertises its guaranteed ordering; the HTTP transport does not assume it for S3-compatible endpoints.

For in-memory S3 simulations, `new MockS3Client({ buckets, pageSize?, now?, authorize? })` requires bucket names. `pageSize` defaults to 1,000 (range 1–1,000), `now` defaults to the current date/time, and optional `authorize(request)` can reject requests. It does not verify a real provider.

| Optional field | Default / meaning |
| --- | --- |
| `prefix` | Empty; canonical relative object-key prefix |
| `readOnly` | `false` |
| `allowNonAtomicRename` | `true`; rename copies then deletes, without rollback guarantees |
| `pageSize` | 1,000; range 1–1,000 |
| `maxReadBytes` | Unlimited unless configured |
| `maxStreamBytes` | Unlimited unless configured |
| `maxListEntries` | Unlimited unless configured |
| `removalLimits.maxRequests` | Unlimited unless configured; transport calls per `rm`, including lookup, listing, and deletes |
| `removalLimits.maxListEntries` | Unlimited unless configured; returned listing entries in aggregate per `rm`, including lookup |
| `removalLimits.maxDeleteObjects` | Unlimited unless configured; objects per `rm` |

Removal limits apply even when shell filesystem-call limits admit a recursive `rm` as one operation. Removal limits default to unlimited and accept a positive safe integer or `Infinity`. Read, stream, listing, and request limits also accept explicit `Infinity`. Traversal stops at the listing/request cap and rejects with `EFBIG`; all delete requests must fit the remaining request budget before the first mutation. Nonrecursive removal checks for children using pages of at most two entries. Configure finite `removalLimits` to bound the work in deployments that need them. These limits count adapter transport calls; retries inside a supplied transport need their own limit. Remote failures or concurrent writers can still cause partial deletion after preflight.

For larger trees, a trusted integration can process one bounded batch per request/job using its explicitly supplied transport. This example uses at most 17 transport calls and retains at most 16 summaries; repeat in a later job until `done`. The prefix must come from trusted deployment configuration, include the filesystem's configured prefix, and end in `/`. This deliberately bypasses filesystem collision checks and deletes directory markers as well as files; serialize it with writers when complete removal is required.

```ts
async function removeBatch(transport, bucket, trustedDirectoryPrefix, abortSignal) {
  const options = { abortSignal };
  const page = await transport.listObjectsV2({
    Bucket: bucket, Prefix: trustedDirectoryPrefix, MaxKeys: 16,
  }, options);
  const objects = page.Contents ?? [];
  if (objects.length > 16 || page.CommonPrefixes?.length
    || objects.some(object => !object.Key?.startsWith(trustedDirectoryPrefix))
    || typeof page.IsTruncated !== "boolean") {
    throw new Error("Invalid batch listing");
  }
  for (const object of objects) {
    await transport.deleteObject({ Bucket: bucket, Key: object.Key }, options);
  }
  return { deleted: objects.length, done: !page.IsTruncated };
}
```

Each batch lists from the beginning because previous keys have been deleted; it does not reuse continuation tokens across mutations. A job runner should cap the number of batches and schedule remaining work separately.

`createS3HttpTransport` requires `endpoint` (an origin without path or credentials), `region`, and `credentials`. Credentials contain `accessKeyId`, `secretAccessKey`, and optional `sessionToken`, or come from an async provider receiving `{ signal }`.

| Optional field | Default / meaning |
| --- | --- |
| `addressingStyle` | `path`; alternative `virtual-hosted` requires a DNS endpoint |
| `listUrlEncoding` | `percent`; alternative `form` |
| `allowInsecureHttp` | `false`; HTTPS required unless explicitly enabled |
| `maxPutBytes`, `maxGetBytes` | Unlimited when omitted or `Infinity`; positive safe integers set byte caps |
| `maxXmlBytes` | Unlimited when omitted or `Infinity`; positive safe integers set a byte cap |
| `requestTimeoutMs` | Unlimited unless configured |
| `enableCopy` | `true`; disabling uses a buffered GET/PUT fallback |
| `verifiedConditionalOperations` | Optional `put`, `copy`, `delete` booleans, each defaulting to false; enable only after verifying the server's semantics |
| `clock` | Current date/time function, used for signing |
| `request` | Optional Node HTTP request factory; Node defaults to HTTP(S), browsers and Workers use global fetch |

</details>

<details>
<summary>Read-only GitHub repositories</summary>

Analyze a repository without cloning it. `openGithubFuseFileSystem` resolves `ref`
(the repository's default branch when omitted) once, then fetches only visited
directory trees and requested blobs from `api.github.com`. Keep the returned `commit.sha` for evidence or blame;
later branch changes do not change this view.
Supplying a full commit SHA also verifies that the response matches that pin.
Opening fetches commit metadata only, never changed-file patches. Branches and
tags first resolve through a SHA-only response; supplied pins skip that request.
Omitting `ref` first reads repository metadata to find the default branch; a
separate branch named `HEAD` does not override that choice.

```ts
import { openGithubFuseFileSystem } from "@poe-platform/safe-fs/fs/github";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, readFuseFile }
  from "@poe-platform/safe-fs/core";

// The host owns the token and transport. The filesystem never receives credentials.
const authenticatedFetch = (url, init) => fetch(url, {
  ...init,
  headers: { ...init.headers, Authorization: `Bearer ${githubToken}` },
});
const repo = await openGithubFuseFileSystem({
  owner: "your-org", repo: "your-project", ref: "main", fetch: authenticatedFetch,
  exclude: path => path === "/vendor", // Optional; nothing is excluded by default.
});
const scratch = createMemoryFuseFileSystem();
const fs = createMountFuseFileSystem([
  { path: "/", core: scratch, readOnly: false },
  { path: "/repo", core: repo, readOnly: true },
]);
try {
  const source = await readFuseFile(fs, "/repo/src/index.ts");
  console.log(repo.commit.sha, source.byteLength);
  // Pass fs to your normal shell, Node bridge, or interpreter.
} finally {
  await fs.destroy();
  await repo.destroy();
  await scratch.destroy();
}
```

When investigations discover repositories along the way, use
`openGithubNamespaceFuseFileSystem` from the same export and mount it once at
`/source`. Existing handles remain valid as new repositories are opened:

```ts
import { openGithubNamespaceFuseFileSystem } from "@poe-platform/safe-fs/fs/github";

const source = await openGithubNamespaceFuseFileSystem({
  fetch: managedGithubFetch,
  resolveCommit: ({ owner, repo, signal }) => pins.resolve(owner, repo, signal),
  repositories: [{
    owner: "your-org", repo: "your-project",
    description: "Application services and shared libraries.\n\nStart in `src/`; tests live beside the code.",
  }],
  exclude: ({ owner, repo, path }) =>
    owner === "your-org" && repo === "your-project" && path === "/vendor",
});
// Mount source at /source; read /source/your-org--your-project/src/index.ts.
```

The trusted resolver returns a full 40-character lowercase commit SHA from the
host's shared pin authority for filesystem, history and blame. Concurrent opens
share resolution; cancellation of one reader leaves the others running.
Root directories use flat `owner--repo` names and contain only configured or
visited repository pairs. There are no owner subdirectories. Configuration and
root listing and repository-directory metadata lookups make no remote requests
and never query GitHub's repository listings. A repository is resolved only when
listing its contents or looking up a child path; opening a directory handle alone
stays local. Missing remote repositories are reported at that first content access.
Owner names follow GitHub's 1–39 character alphanumeric/single-hyphen naming rules;
leading, trailing or consecutive hyphens are rejected. The first `--` separates
the owner, so repository names may contain further `--` sequences.
The root also contains a read-only `AGENTS.md` generated from the configured
Markdown descriptions, including multiple paragraphs and source pointers, with
relative `./owner--repo/` links that work at any mount path. Reading or inspecting
this guide never resolves pins or fetches GitHub data. Its UTF-8 size is bounded by
`maxBlobBytes`.
When parsing a Markdown catalog, pass each repository section's entire body as
`description`. Edit your host configuration or its Markdown sources, then create
a new view to update the guide. Later repository discovery does not change it or
incorporate remote instructions; each repository's own `AGENTS.md` stays a separate
source file. The root name `AGENTS.md` is reserved for the generated guide.
Nothing is excluded by default, including `web/`, `artifacts/`, `pypkgs/`, tests,
docs and `AGENTS.md`. Exclusions receive the repository and its absolute path.
Destroying the collection releases every repository's retained state.

The provider itself refuses all writes, even without a read-only mount flag.
Exclusions use absolute repository paths and apply to every descendant, including
direct lookups. The predicate must be pure and stable for the view's lifetime.
Symlinks are fetched lazily and followed within their repository, including linked
skill directories. Absolute targets start at the repository root. Links cannot
escape into other repositories or mounts, and excluded targets remain hidden.
Submodules are listed as directories but cannot be entered (`ENOTSUP`).
Git LFS pointers remain ordinary file bytes.
Only UTF-8 names of at most 255 bytes and paths of at most 4,096 bytes are supported.
Truncated GitHub tree responses fail instead of returning incomplete directories.

Directory listings never download blobs. A first file read downloads its complete
base64 blob; subsequent positioned reads use the bounded cache. Concurrent readers
share a request. Cancelling one reader does not cancel others; the last reader or
`destroy()` aborts transport. The injected fetch must honor `signal` and redirect
policy. The host's managed transport owns rate-limit waits, retries, concurrency
and network deadlines; the provider adds no retry loop or default timeout.
Authentication failures and transport
exceptions produce filesystem errors without response bodies or credentials.

All configured `limits` accept positive safe integers. Collection limits apply
across all repositories:

| Limit | Default |
| --- | --- |
| `maxRequests` | 10,000 over the view's lifetime |
| `maxConcurrentRequests`, `maxPendingReads` | 8 requests, 128 waiting reads; overflow returns `EBUSY` |
| `requestTimeoutMs` | Unlimited unless configured; includes managed transport waits |
| `maxResponseBytes`, `maxBlobBytes` | 24 MiB JSON response, 16 MiB decoded file |
| `maxCacheBytes` | 32 MiB combined tree/blob accounting; least recently used entries are evicted |
| `maxTreeEntries` | 100,000 per directory |
| `maxInodes`, `maxHandles` | 16,384 retained inodes, 256 file/directory handles |
| `maxRepositories` (collection only) | 128 seeded or visited repository pairs; overflow returns `ENFILE` |

Response collection, JSON parsing, and base64 decoding require temporary memory in
addition to the cache, bounded by the response limit and concurrent request count.
Limits reject excess data (`EFBIG`), inodes (`ENFILE`), or handles (`EMFILE`).
The opening `signal` cancels ref resolution; later filesystem calls take their own
signals. Destroy the repository core when its owner is finished with all mounts.

</details>

<details>
<summary>WebDAV options</summary>

`createWebDavFuseFileSystem` requires `baseUrl` and `fetch`.

| Optional field | Default / meaning |
| --- | --- |
| `headers` | Empty; explicit authentication/custom headers. Protocol-reserved headers are rejected; authorization and cookies require HTTPS. |
| `requestStreamSupport` | `native` for global Fetch, otherwise false; accepts `native` or a boolean declaration for the injected transport |
| `maxResponseBytes` | Unlimited unless configured; applies to decoded response bytes |
| `maxXmlBytes` | Unlimited unless configured; applies before metadata decoding/parsing |
| `xmlLimits` | Optional `maxNodes`, `maxContentNodes`, `maxDepth`, and `maxAttributes`; each accepts a positive safe integer or `Infinity`, and is unlimited unless configured |
| `maxEntries` | Unlimited unless configured |
| `timeoutMs` | Unlimited unless configured |
| `overwritePolicy` | `lock`; alternative `etag` uses conditional overwrites |
| `atomicEmptyDirectory` | Optional trusted binding with the canonical `namespaceUrl` and `removeEmptyDirectory` callback; required for strict empty-only `rmdir` |

Known identity Content-Length responses use one result buffer; other responses grow storage up to the configured ceiling and return a view without a final copy. Growth can temporarily retain the old and new buffers (up to three times the response size), plus transport chunks. Hosts can configure per-response limits to budget for metadata parsing, text decoding, transport buffers, and concurrent reads. Use streaming reads for large files. Streaming range reads use HTTP byte ranges and validate the returned offsets, length, and revision. Servers that ignore ranges fall back to streaming and discarding the prefix; `maxResponseBytes` still applies to the full response in that case.

WebDAV `maxEntries`, `maxResponseBytes`, `maxXmlBytes`, and per-read `maxBytes` accept explicit `Infinity`. WebDAV metadata structure limits are disabled by default; configure `xmlLimits` independently of `maxEntries`. Text is bounded by `maxXmlBytes`. Exceeding a structural budget reports `EFBIG`; parsing yields cooperatively so caller cancellation and `timeoutMs` remain active.

See the [binding types](src/fs/webdav/webdav.ts) before implementing atomic directory removal. A recursive WebDAV DELETE does not satisfy that contract.

</details>

## Safety boundary and limitations

- **Grant storage explicitly.** A rooted host core confines native traversal to its retained namespace, but it does not promise atomic conditional mutations or OS-wide transactions. Unsupported guarantees reject before effects.
- **Retain and retire authority.** Lookup references and open handles have separate lifetimes. Destroy owned views and backends after use; destroying a borrowed wrapper does not grant ownership of its backing storage.
- **Removal and history are separate.** Ordinary unlink, rmdir, and recursive removal do not create trash. Versioned providers may retain history independently.
- **Remote storage has different semantics.** S3 rename copies then deletes and is non-atomic; set `allowNonAtomicRename: false` to reject it. `S3RenameError` reports partial progress. Strict WebDAV empty-directory removal requires a qualified binding. Identity or atomicity cannot be added by copying metadata or setting a flag.
- **Bridges implement a subset of Node.** Synchronous/callback APIs, watchers, and Node file-handle objects are outside their interface. Unsupported options fail explicitly.
- **Browser access uses supplied transports.** CORS and server behavior still apply. Host storage and kernel mounting are unavailable; there is no implicit OPFS or host fallback. Portable bridge temporary names need secure randomness; native overlay scratch has no generated name.
- **Capabilities are resource-specific.** Unknown allocation, identity, readiness, or durability remains unknown. Diagnostic stats cannot authorize cross-core operations. Kernel/macOS/arm64 qualification must be performed on the corresponding environment.
