import type { FsOptions } from "../../contracts/filesystem.js";
import type { FuseDirectoryHandle, FuseFileHandle, FuseFileSystem, FuseInode, FuseStat } from "../../contracts/fuse.js";
import { FsError } from "../../contracts/errors.js";
import { collectBytes } from "../../contracts/io.js";
import { abortable, composeAbortSignals } from "../../contracts/abort.js";
import { createReadOnlyFuseFileSystem } from "../readonly/index.js";

export interface GithubLimits {
  /** Total requests over this filesystem's lifetime, including ref resolution. */
  readonly maxRequests?: number;
  readonly maxConcurrentRequests?: number;
  readonly maxPendingReads?: number;
  /** Optional deadline including managed transport waits; omitted leaves deadlines to the transport. */
  readonly requestTimeoutMs?: number;
  readonly maxResponseBytes?: number;
  /** Maximum remote blob or locally generated repository guide size in UTF-8 bytes. */
  readonly maxBlobBytes?: number;
  /** Combined tree/blob cache accounting, including tree names and records. */
  readonly maxCacheBytes?: number;
  readonly maxTreeEntries?: number;
  readonly maxInodes?: number;
  readonly maxHandles?: number;
}

export interface GithubFuseOptions {
  readonly owner: string;
  readonly repo: string;
  /** Branch, tag or commit; omitted selects the repository's default branch. */
  readonly ref?: string;
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Pure predicate on absolute repository paths, e.g. /vendor. Excludes descendants too. */
  readonly exclude?: (path: string) => boolean;
  readonly limits?: GithubLimits;
  /** Cancels opening. Later operations use their own signals. */
  readonly signal?: AbortSignal;
}

export interface GithubFuseFileSystem extends FuseFileSystem {
  readonly commit: Readonly<{ sha: string; tree: string }>;
}

export interface GithubNamespaceOptions {
  readonly fetch: GithubFuseOptions["fetch"];
  /** Trusted shared pin authority, also used by the host for history and blame. */
  readonly resolveCommit: (repository: { owner: string; repo: string; signal: AbortSignal }) => Promise<string>;
  /** Local catalog with caller-supplied Markdown descriptions for root AGENTS.md; never opens or fetches repositories. */
  readonly repositories?: readonly { owner: string; repo: string; description: string }[];
  readonly exclude?: (entry: { owner: string; repo: string; path: string }) => boolean;
  /** All limits apply across the collection, not independently to each repository. */
  readonly limits?: GithubLimits & { readonly maxRepositories?: number };
  readonly signal?: AbortSignal;
}

type TreeEntry = { name: string; sha: string; mode: string; type: "file" | "directory" | "symlink"; size: number };
type Repository = { owner: string; repo: string; prefix: string; root: FuseInode; pin?: string; commit?: GithubFuseFileSystem["commit"] };
type Node = { path: string; entry: TreeEntry; refs: number; handles: number; repository?: Repository; children?: Map<string, FuseInode>; content?: Uint8Array };
type Pending<Value> = { controller: AbortController; promise: Promise<Value>; readers: number };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const defaults = {
  maxRequests: 10_000, maxConcurrentRequests: 8, maxPendingReads: 128,
  maxResponseBytes: 24 * 1024 * 1024, maxBlobBytes: 16 * 1024 * 1024, maxCacheBytes: 32 * 1024 * 1024,
  maxTreeEntries: 100_000, maxInodes: 16_384, maxHandles: 256,
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FsError("EIO");
  return value as Record<string, unknown>;
}
function hash(value: unknown): string {
  if (typeof value !== "string" || value.length !== 40 || [...value].some(c => !"0123456789abcdef".includes(c))) throw new FsError("EIO");
  return value;
}
function component(value: string): boolean {
  return value.length > 0 && value !== "." && value !== ".." && !value.includes("/") && !value.includes("\\") &&
    [...value].every(c => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127) &&
    encoder.encode(value).byteLength <= 255 && decoder.decode(encoder.encode(value)) === value;
}
function repositoryComponent(value: string): boolean {
  return typeof value === "string" && component(value) &&
    [...value].every(c => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.".includes(c));
}
function ownerComponent(value: string): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 39 &&
    !value.startsWith("-") && !value.endsWith("-") && !value.includes("--") &&
    [...value].every(c => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-".includes(c));
}

/** Open one immutable repository view. No ambient transport, cloning or write synchronization. */
export const openGithubFuseFileSystem: (options: GithubFuseOptions) => Promise<GithubFuseFileSystem> = openGithubFileSystem;
/** Mount once; discover /owner--repo lazily without replacing existing inode authority. */
export const openGithubNamespaceFuseFileSystem: (options: GithubNamespaceOptions) => Promise<FuseFileSystem> = openGithubFileSystem;

async function openGithubFileSystem(options: GithubFuseOptions): Promise<GithubFuseFileSystem>;
async function openGithubFileSystem(options: GithubNamespaceOptions): Promise<FuseFileSystem>;
async function openGithubFileSystem(options: GithubFuseOptions | GithubNamespaceOptions): Promise<FuseFileSystem> {
  const leaf = "owner" in options ? options : undefined;
  const namespace = "resolveCommit" in options ? options : undefined;
  const { fetch } = options;
  const ref = leaf?.ref ?? "HEAD";
  if (leaf && (!ownerComponent(leaf.owner) || !repositoryComponent(leaf.repo)) || typeof fetch !== "function" ||
    !leaf && typeof namespace?.resolveCommit !== "function" ||
    typeof ref !== "string" || ref.length > 1024 || !ref.split("/").every(component) ||
    ref.includes("..") || ref.includes("@{") || [...ref].some(c => " ~^:?*[%#".includes(c)) ||
    ref.split("/").some(c => c.startsWith(".") || c.endsWith(".") || c.endsWith(".lock"))) throw new FsError("EINVAL");
  const limits: typeof defaults & GithubLimits & { maxRepositories: number } = { ...defaults, maxRepositories: 128, ...options.limits };
  for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || value <= 0) throw new FsError("EINVAL");
  if (limits.requestTimeoutMs !== undefined && limits.requestTimeoutMs > 2_147_483_647) throw new FsError("EINVAL");
  const lifetime = new AbortController();
  let requests = 0, active = 0, pending = 0, cacheBytes = 0;
  const cache = new Map<string, { value: TreeEntry[] | Uint8Array; bytes: number }>();
  const inflight = new Map<string, Pending<TreeEntry[] | Uint8Array>>();
  const openings = new Map<string, Pending<GithubFuseFileSystem["commit"]>>();

  // A cancelled caller detaches; only the last reader cancels shared transport.
  async function coalesce<Value>(operations: Map<string, Pending<Value>>, key: string, signal: AbortSignal | undefined,
    start: (signal: AbortSignal) => Promise<Value>): Promise<Value> {
    lifetime.signal.throwIfAborted();
    signal?.throwIfAborted();
    if (pending >= limits.maxPendingReads) throw new FsError("EBUSY");
    let shared = operations.get(key);
    if (!shared || shared.controller.signal.aborted) {
      const controller = new AbortController();
      const scope = composeAbortSignals([lifetime.signal, controller.signal]);
      const promise = Promise.resolve().then(() => start(scope.signal)).finally(() => {
        scope.dispose();
        if (operations.get(key)?.controller === controller) operations.delete(key);
      });
      shared = { controller, promise, readers: 0 };
      operations.set(key, shared);
    }
    pending++; shared.readers++;
    try { return await abortable(shared.promise, signal); }
    finally {
      pending--; shared.readers--;
      if (!shared.readers) shared.controller.abort(new FsError("ECANCELED"));
    }
  }

  async function load(key: string, signal: AbortSignal | undefined,
    decode: (body: Record<string, unknown>) => TreeEntry[] | Uint8Array): Promise<TreeEntry[] | Uint8Array> {
    lifetime.signal.throwIfAborted(); signal?.throwIfAborted();
    const hit = cache.get(key);
    if (hit) { cache.delete(key); cache.set(key, hit); return hit.value; }
    return coalesce(inflight, key, signal, async signal => {
      const body = await request(key, signal);
      signal.throwIfAborted();
      const value = decode(body);
      const bytes = value instanceof Uint8Array ? value.byteLength + 128 :
        value.reduce((total, item) => total + 256 + item.name.length * 2, 128);
      if (bytes <= limits.maxCacheBytes) {
        while (cacheBytes + bytes > limits.maxCacheBytes) {
          const oldest = cache.keys().next().value!;
          cacheBytes -= cache.get(oldest)!.bytes; cache.delete(oldest);
        }
        cache.set(key, { value, bytes }); cacheBytes += bytes;
      }
      return value;
    });
  }

  async function request(key: string, signal: AbortSignal, shaOnly = false): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    if (active >= limits.maxConcurrentRequests) throw new FsError("EBUSY");
    if (requests >= limits.maxRequests) throw new FsError("EFBIG");
    requests++; active++;
    const timeout = new AbortController();
    const timer = limits.requestTimeoutMs === undefined ? undefined :
      setTimeout(() => timeout.abort(new FsError("ETIMEDOUT")), limits.requestTimeoutMs);
    const scope = composeAbortSignals([signal, timeout.signal]);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    // Keep the transport slot until even a noncooperative fetch settles.
    let transport: Promise<Response> | undefined;
    try {
      transport = Promise.resolve().then(() => {
        scope.signal.throwIfAborted();
        return fetch(`https://api.github.com/repos/${key}`, { method: "GET", redirect: "error", credentials: "omit", signal: scope.signal,
          headers: { Accept: shaOnly ? "application/vnd.github.sha" : "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
      });
      void transport.then(response => {
        if (scope.signal.aborted) void response.body?.cancel().catch(() => {});
      }, () => {});
      let response: Response;
      try { response = await abortable(transport, scope.signal); }
      catch { scope.signal.throwIfAborted(); throw new FsError("EIO"); }
      if (response.url && response.url !== `https://api.github.com/repos/${key}` || response.redirected || !response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new FsError(response.status === 404 ? "ENOENT" : response.status === 401 || response.status === 403 ? "EACCES" : "EIO");
      }
      reader = response.body?.getReader();
      if (!reader) throw new FsError("EIO");
      const input = reader;
      const body = await collectBytes({
        async *[Symbol.asyncIterator]() {
          while (true) {
            let chunk: Awaited<ReturnType<typeof input.read>>;
            try { chunk = await abortable(input.read(), scope.signal); }
            catch { scope.signal.throwIfAborted(); throw new FsError("EIO"); }
            if (chunk.done) return;
            yield chunk.value;
          }
        },
      }, { maxBytes: limits.maxResponseBytes, signal: scope.signal });
      scope.signal.throwIfAborted();
      try {
        const text = decoder.decode(body);
        return shaOnly ? { sha: hash(text.trim()) } : record(JSON.parse(text));
      }
      catch { throw new FsError("EIO"); }
    } finally {
      if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      clearTimeout(timer); scope.dispose();
      if (transport) void transport.then(() => { active--; }, () => { active--; }); else active--;
    }
  }

  async function openRepository(repository: Repository, signal?: AbortSignal): Promise<void> {
    lifetime.signal.throwIfAborted(); signal?.throwIfAborted();
    if (repository.commit) return;
    const key = `${repository.owner}/${repository.repo}`;
    await coalesce(openings, key, signal, async signal => {
      signal.throwIfAborted();
      let revision = ref;
      if (namespace) {
        if (!repository.pin) {
          try {
            const pin = await abortable(Promise.resolve().then(() => namespace.resolveCommit({ owner: repository.owner, repo: repository.repo, signal })), signal);
            signal.throwIfAborted();
            repository.pin = hash(pin);
          } catch { signal.throwIfAborted(); throw new FsError("EIO"); }
        }
        revision = repository.pin;
      } else if (leaf?.ref === undefined) {
        const branch = (await request(key, signal)).default_branch;
        if (typeof branch !== "string" || !branch) throw new FsError("EIO");
        // A literal HEAD branch or a same-named tag must not select other code.
        revision = `refs/heads/${branch}`;
      }
      let pin = revision.toLowerCase();
      if (pin.length !== 40 || ![...pin].every(c => "0123456789abcdef".includes(c))) {
        pin = hash((await request(`${key}/commits/${encodeURIComponent(revision)}`, signal, true)).sha);
      }
      // The Git metadata endpoint has no changed-file patches or source payloads.
      const body = await request(`${key}/git/commits/${pin}`, signal);
      signal.throwIfAborted();
      const commit = Object.freeze({ sha: hash(body.sha), tree: hash(record(body.tree).sha) });
      if (pin !== commit.sha) throw new FsError("EIO");
      repository.commit = commit;
      nodes.get(repository.root)!.entry.sha = commit.tree;
      return commit;
    });
  }

  async function tree(repository: Repository, sha: string, signal?: AbortSignal): Promise<TreeEntry[]> {
    return await load(`${repository.owner}/${repository.repo}/git/trees/${sha}`, signal, body => {
      if (hash(body.sha) !== sha || body.truncated !== false || !Array.isArray(body.tree)) throw new FsError("EIO");
      if (body.tree.length > limits.maxTreeEntries) throw new FsError("EFBIG");
      const names = new Set<string>();
      return body.tree.map(value => {
        const entry = record(value);
        if (typeof entry.path !== "string" || !component(entry.path) || names.has(entry.path)) throw new FsError("EIO");
        names.add(entry.path);
        const sha = hash(entry.sha);
        const mode = entry.mode;
        const directory = mode === "040000" && entry.type === "tree";
        const submodule = mode === "160000" && entry.type === "commit";
        const file = (mode === "100644" || mode === "100755" || mode === "120000") && entry.type === "blob";
        if (!directory && !submodule && !file) throw new FsError("EIO");
        if (file && (typeof entry.size !== "number" || !Number.isSafeInteger(entry.size) || entry.size < 0)) throw new FsError("EIO");
        return { name: entry.path, sha, mode: mode as string, type: directory || submodule ? "directory" : mode === "120000" ? "symlink" : "file", size: file ? entry.size as number : 0 };
      });
    }) as TreeEntry[];
  }
  async function blob(repository: Repository, entry: TreeEntry, signal?: AbortSignal): Promise<Uint8Array> {
    if (entry.size > limits.maxBlobBytes) throw new FsError("EFBIG");
    const data = await load(`${repository.owner}/${repository.repo}/git/blobs/${entry.sha}`, signal, body => {
      if (hash(body.sha) !== entry.sha || body.size !== entry.size || body.encoding !== "base64" || typeof body.content !== "string") throw new FsError("EIO");
      const content = body.content.split("\n").join("");
      if (content.length !== Math.ceil(entry.size / 3) * 4) throw new FsError("EIO");
      let binary: string;
      try { binary = atob(content); } catch { throw new FsError("EIO"); }
      if (binary.length !== entry.size || btoa(binary) !== content) throw new FsError("EIO");
      return Uint8Array.from(binary, c => c.charCodeAt(0));
    }) as Uint8Array;
    if (data.byteLength !== entry.size) throw new FsError("EIO");
    return data;
  }

  const root = {} as FuseInode;
  const nodes = new Map<FuseInode, Node>([[root, { path: "", entry: { name: "", sha: "", mode: "040000", type: "directory", size: 0 }, refs: 1, handles: 0, children: new Map() }]]);
  const paths = new Map<string, FuseInode>([["", root]]);
  const repositories = new Map<string, Repository>();
  const files = new Map<FuseFileHandle, FuseInode>();
  const directories = new Map<FuseDirectoryHandle, FuseInode>();
  function virtual(parent: FuseInode, name: string, content?: Uint8Array): FuseInode {
    const value = nodes.get(parent)!;
    const existing = value.children!.get(name);
    if (existing) return existing;
    if (nodes.size >= limits.maxInodes) throw new FsError("ENFILE");
    const ino = {} as FuseInode, path = value.path + "/" + name;
    nodes.set(ino, { path, entry: { name, sha: "", mode: content ? "100644" : "040000", type: content ? "file" : "directory", size: content?.byteLength ?? 0 }, refs: 0, handles: 0,
      ...(content ? { content } : { children: new Map() }) });
    paths.set(path, ino); value.children!.set(name, ino);
    return ino;
  }
  function discover(owner: string, repo: string): Repository {
    if (!ownerComponent(owner) || !repositoryComponent(repo) || namespace && !component(`${owner}--${repo}`)) throw new FsError("EINVAL");
    const key = `${owner}/${repo}`, existing = repositories.get(key);
    if (existing) return existing;
    if (repositories.size >= limits.maxRepositories) throw new FsError("ENFILE");
    const ino = leaf ? root : virtual(root, `${owner}--${repo}`);
    const repository: Repository = { owner, repo, root: ino, prefix: nodes.get(ino)!.path };
    nodes.get(ino)!.repository = repository;
    delete nodes.get(ino)!.children;
    repositories.set(key, repository);
    return repository;
  }
  options.signal?.throwIfAborted();
  if (leaf) await openRepository(discover(leaf.owner, leaf.repo), options.signal);
  else {
    let guide = "# Repositories\n";
    for (const entry of namespace!.repositories ?? []) {
      if (!ownerComponent(entry.owner) || !repositoryComponent(entry.repo) ||
        typeof entry.description !== "string") throw new FsError("EINVAL");
      // Reject oversized strings before concatenating or allocating their UTF-8 bytes.
      if (entry.description.length > limits.maxBlobBytes) throw new FsError("EFBIG");
      guide += `\n## [${entry.owner}/${entry.repo}](./${entry.owner}--${entry.repo}/)\n\n${entry.description}\n`;
      if (guide.length > limits.maxBlobBytes) throw new FsError("EFBIG");
    }
    const content = encoder.encode(guide);
    if (content.byteLength > limits.maxBlobBytes) throw new FsError("EFBIG");
    virtual(root, "AGENTS.md", content);
    for (const entry of namespace!.repositories ?? []) discover(entry.owner, entry.repo);
  }
  function node(ino: FuseInode, settings?: FsOptions): Node {
    lifetime.signal.throwIfAborted(); settings?.signal?.throwIfAborted();
    const value = nodes.get(ino);
    if (!value) throw new FsError("EBADF");
    return value;
  }
  function stat(value: Node): FuseStat {
    return { type: value.entry.type, size: BigInt(value.entry.size), mode: value.entry.type === "directory" || value.entry.mode === "100755" ? 0o555 : 0o444,
      nlink: 1n, atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n, permissions: true };
  }
  function retire(ino: FuseInode): void {
    const value = nodes.get(ino)!;
    if (ino !== root && !value.children && !value.content && value.repository?.root !== ino && !value.refs && !value.handles) { nodes.delete(ino); paths.delete(value.path); }
  }
  function directory(value: Node): void {
    if (value.entry.mode === "160000") throw new FsError("ENOTSUP");
    if (value.entry.type !== "directory") throw new FsError("ENOTDIR");
  }
  function regular(value: Node): void {
    if (value.entry.mode === "160000" || value.entry.type === "symlink") throw new FsError("ENOTSUP");
    if (value.entry.type !== "file") throw new FsError("EISDIR");
  }
  function excluded(repository: Repository, path: string): boolean {
    if (!options.exclude) return false;
    let ancestor = "";
    for (const name of path.slice(repository.prefix.length).split("/").slice(1)) {
      ancestor += "/" + name;
      if (leaf?.exclude?.(ancestor) || namespace?.exclude?.({ owner: repository.owner, repo: repository.repo, path: ancestor })) return true;
    }
    return false;
  }
  function file(ino: FuseInode, fh: FuseFileHandle, settings?: FsOptions): Node {
    const value = node(ino, settings);
    if (files.get(fh) !== ino) throw new FsError("EBADF");
    return value;
  }
  const backing: FuseFileSystem = {
    root,
    async destroy() { nodes.clear(); paths.clear(); repositories.clear(); files.clear(); directories.clear(); cache.clear(); cacheBytes = 0; },
    async lookup(parent, name, settings) {
      const value = node(parent, settings); directory(value);
      let spelling: string;
      try { spelling = decoder.decode(name); } catch { throw new FsError("EINVAL"); }
      if (!component(spelling)) throw new FsError("EINVAL");
      if (value.children) {
        let ino = value.children.get(spelling);
        if (!ino) {
          const separator = spelling.indexOf("--");
          if (separator < 0) throw new FsError(repositoryComponent(spelling) ? "ENOENT" : "EINVAL");
          const repository = discover(spelling.slice(0, separator), spelling.slice(separator + 2));
          ino = repository.root;
        }
        const retained = nodes.get(ino)!;
        if (retained.refs === Number.MAX_SAFE_INTEGER) throw new FsError("ENFILE");
        retained.refs++;
        return { ino, attr: stat(retained), boundary: retained.repository?.root ?? root };
      }
      const repository = value.repository!;
      const path = value.path + "/" + spelling;
      if (encoder.encode(path).byteLength > 4096) throw new FsError("ENAMETOOLONG");
      if (excluded(repository, path)) throw new FsError("ENOENT");
      await openRepository(repository, settings?.signal);
      const entry = (await tree(repository, value.entry.sha, settings?.signal)).find(item => item.name === spelling);
      if (!entry) throw new FsError("ENOENT");
      let ino = paths.get(path);
      if (!ino) {
        if (nodes.size >= limits.maxInodes) throw new FsError("ENFILE");
        ino = {} as FuseInode; paths.set(path, ino); nodes.set(ino, { path, entry, refs: 0, handles: 0, repository });
      }
      const retained = nodes.get(ino)!;
      if (retained.refs === Number.MAX_SAFE_INTEGER) throw new FsError("ENFILE");
      retained.refs++;
      return { ino, attr: stat(retained), boundary: repository.root };
    },
    async forget(ino, count) {
      const value = nodes.get(ino);
      if (!value) throw new FsError("EBADF");
      if (!Number.isSafeInteger(count) || count < 0 || count > value.refs) throw new FsError("EINVAL");
      value.refs -= count; retire(ino);
    },
    async getattr(ino, fh, settings) {
      const value = fh === undefined ? node(ino, settings) : file(ino, fh, settings);
      if (settings?.expected !== undefined) throw new FsError("ENOTSUP");
      return stat(value);
    },
    async access(ino, mask, settings) {
      const value = node(ino, settings);
      if ((mask & 1) && value.entry.type === "file" && value.entry.mode !== "100755") throw new FsError("EACCES");
    },
    async sameInode(ino, other, settings) { node(ino, settings); node(other, settings); return ino === other; },
    async open(ino, settings) {
      const value = node(ino, settings); regular(value);
      if (settings?.synchronization !== undefined || settings?.special !== undefined) throw new FsError("ENOTSUP");
      if (files.size + directories.size >= limits.maxHandles) throw new FsError("EMFILE");
      const fh = {} as FuseFileHandle; files.set(fh, ino); value.handles++; return fh;
    },
    async fileInfo(ino, fh, settings) { file(ino, fh, settings); return { seekable: true, wholeFile: true }; },
    async seekEnd(ino, fh, settings) { return BigInt(file(ino, fh, settings).entry.size); },
    async read(ino, fh, offset, size, settings) {
      const value = file(ino, fh, settings);
      if (typeof offset !== "bigint" || offset < 0n || offset > 0x7fffffffffffffffn || !Number.isSafeInteger(size) || size < 0) throw new FsError("EINVAL");
      if (value.repository && excluded(value.repository, value.path)) throw new FsError("ENOENT");
      if (!size || offset >= BigInt(value.entry.size)) return new Uint8Array();
      return (value.content ?? await blob(value.repository!, value.entry, settings?.signal)).slice(Number(offset), Number(offset) + Math.min(size, value.entry.size));
    },
    async release(ino, fh) {
      if (files.get(fh) !== ino) throw new FsError("EBADF");
      files.delete(fh); nodes.get(ino)!.handles--; retire(ino);
    },
    async readlink(ino, settings) {
      const value = node(ino, settings);
      if (value.entry.type !== "symlink") throw new FsError("EINVAL");
      if (excluded(value.repository!, value.path)) throw new FsError("ENOENT");
      const target = await blob(value.repository!, value.entry, settings?.signal);
      if (target.includes(0)) throw new FsError("EIO");
      // Lookup's repository boundary confines link expansion, including suffixes.
      return target.slice();
    },
    async opendir(ino, settings) {
      const value = node(ino, settings); directory(value);
      if (files.size + directories.size >= limits.maxHandles) throw new FsError("EMFILE");
      const dh = {} as FuseDirectoryHandle; directories.set(dh, ino); value.handles++; return dh;
    },
    async readdir(ino, dh, offset, maxEntries, settings) {
      const value = node(ino, settings);
      if (directories.get(dh) !== ino) throw new FsError("EBADF");
      if (typeof offset !== "bigint" || offset < 0n || offset > 0xffffffffffffffffn || !Number.isSafeInteger(maxEntries) || maxEntries < 0) throw new FsError("EINVAL");
      if (!maxEntries) return { entries: [], eof: false };
      if (value.children && value.children.size > limits.maxTreeEntries) throw new FsError("EFBIG");
      if (value.repository) await openRepository(value.repository, settings?.signal);
      const entries = value.children ? [...value.children.values()].map(ino => nodes.get(ino)!.entry) :
        await tree(value.repository!, value.entry.sha, settings?.signal);
      if (offset > BigInt(entries.length)) throw new FsError("EINVAL");
      const page = [];
      let index = Number(offset);
      while (index < entries.length && page.length < maxEntries) {
        const entry = entries[index++]!;
        if (!value.repository || !excluded(value.repository, value.path + "/" + entry.name)) page.push({ name: encoder.encode(entry.name), type: entry.type, nextOffset: BigInt(index) });
      }
      return { entries: page, eof: index === entries.length };
    },
    async releasedir(ino, dh) {
      if (directories.get(dh) !== ino) throw new FsError("EBADF");
      directories.delete(dh); nodes.get(ino)!.handles--; retire(ino);
    },
  };
  const view = createReadOnlyFuseFileSystem(backing);
  const close = view.destroy;
  let destroying: Promise<void> | undefined;
  view.destroy = () => {
    if (destroying) return destroying;
    lifetime.abort(new FsError("EBADF"));
    destroying = close().finally(() => backing.destroy());
    return destroying;
  };
  return leaf ? Object.defineProperty(view, "commit", { value: repositories.values().next().value!.commit, enumerable: true }) : view;
}
