import { resolveFusePath, statFusePath, type ResolvedFusePath } from "@poe-code/safe-fs/runtime-core";
import { interruptible } from "safe-bash-contracts/runtime-control";
import type { FuseFileSystem } from "../contracts/index.js";
import type { InvocationScope } from "./cleanup.js";
import type { ShellLimits } from "./types.js";
import { shellValueByteLength } from "../contracts/value.js";

const maxCacheEntries = 256;
const maxCacheBytes = 64 * 1024;

export class PathLookup {
  readonly #entries = new Map<string, boolean>();
  readonly #inflight = new Map<string, {
    fs: FuseFileSystem;
    generation: number;
    controller: AbortController;
    result: Promise<boolean>;
    callers: number;
  }>();
  #inflightCount = 0;
  #inflightBytes = 0;
  #directory: { fs: FuseFileSystem; path: string } | undefined;
  #bytes = 0;
  #pending = 0;
  #generation = 0;
  #metadataFs: FuseFileSystem | undefined;
  #metadataRevision: object | undefined;

  get revision(): number | undefined {
    if (this.#metadataFs) {
      const revision = this.#metadataFs.metadataRevision;
      if (revision !== this.#metadataRevision) {
        this.invalidateSync();
        this.#metadataRevision = revision;
      }
      if (revision === undefined) return undefined;
    }
    return this.#pending ? undefined : this.#generation;
  }

  invalidateSync(): void {
    this.#directory = undefined;
    if (this.#entries.size > 0) {
      this.#entries.clear();
      this.#bytes = 0;
    }
    this.#generation++;
  }

  beginSuspension(): void {
    this.#directory = undefined;
    if (this.#entries.size > 0) {
      this.#entries.clear();
      this.#bytes = 0;
    }
    this.#generation++;
    this.#pending++;
  }

  endSuspension(): void {
    this.#pending--;
    this.#generation++;
  }

  suspend(): () => void {
    this.beginSuspension();
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      this.endSuspension();
    };
  }

  suspendUntilClosed(scope: InvocationScope, fs?: FuseFileSystem): void {
    scope.assertOpen();
    // A provider revision covers writes through captured references too. Keep
    // checking it on cache reads and publication, including throughout next().
    if (fs?.metadataRevision !== undefined) {
      if (this.#metadataFs !== fs) {
        this.invalidateSync();
        this.#metadataFs = fs;
        this.#metadataRevision = fs.metadataRevision;
      }
      return;
    }
    const resume = this.suspend();
    scope.registerFinalizer(resume);
  }

  hasMiss(path: string): boolean {
    return this.revision !== undefined && this.#entries.get(path) === false;
  }

  remember(path: string, file: boolean, generation: number | undefined): void {
    // Keep the admitted working set until mutation. Evicting on each overflow
    // makes an ordered scan just beyond capacity miss every candidate forever.
    if (generation === undefined || generation !== this.revision || this.#entries.size >= maxCacheEntries || this.#entries.has(path)) return;
    const bytes = shellValueByteLength(path) + 64;
    if (this.#bytes + bytes <= maxCacheBytes) {
      this.#entries.set(path, file);
      this.#bytes += bytes;
    }
  }

  async isDirectory(fs: FuseFileSystem, path: string, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const revision = this.revision;
    if (revision !== undefined && this.#directory?.fs === fs && this.#directory.path === path) return true;
    const directory = (await statFusePath(fs, path, { signal })).type === "directory";
    signal.throwIfAborted();
    // Child startup repeatedly validates OLDPWD. Retain only the last successful
    // walk, and never publish a result across mutation or opaque execution.
    if (directory && revision !== undefined && revision === this.revision
      && shellValueByteLength(path) + 64 <= maxCacheBytes) this.#directory = { fs, path };
    return directory;
  }

  async isFile(fs: FuseFileSystem, path: string, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted();
    const generation = this.revision;
    const cached = generation === undefined ? undefined : this.#entries.get(path);
    if (cached !== undefined) return cached;
    const bytes = shellValueByteLength(path) + 64;
    let pending = this.#inflight.get(path);
    if (generation === undefined) return this.probe(fs, path, signal, generation);
    if (!pending || pending.fs !== fs || pending.generation !== generation) {
      // Count retired generations until their walks settle, so invalidation
      // cannot admit an unbounded set of shared probes.
      if (this.#inflightCount >= maxCacheEntries || this.#inflightBytes + bytes > maxCacheBytes) {
        return this.probe(fs, path, signal, generation);
      }
      const controller = new AbortController();
      const entry = { fs, generation, controller, callers: 0,
        result: this.probe(fs, path, controller.signal, generation).finally(() => {
          if (this.#inflight.get(path) === entry) this.#inflight.delete(path);
          this.#inflightCount--;
          this.#inflightBytes -= bytes;
        }),
      };
      this.#inflightCount++;
      this.#inflightBytes += bytes;
      this.#inflight.set(path, entry);
      pending = entry;
    }
    pending.callers++;
    try { return await interruptible(pending.result, signal); }
    finally {
      if (--pending.callers === 0 && signal.aborted) {
        if (this.#inflight.get(path) === pending) this.#inflight.delete(path);
        pending.controller.abort(signal.reason);
      }
    }
  }

  private async probe(fs: FuseFileSystem, path: string, signal: AbortSignal, generation: number | undefined): Promise<boolean> {
    let file: boolean;
    try {
      file = (await statFusePath(fs, path, { signal })).type === "file";
    } catch (error) {
      signal.throwIfAborted();
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      file = false;
    }
    signal.throwIfAborted();
    this.remember(path, file, generation);
    return file;
  }
}

// Retain directories only during one discovery batch. Mutation generations and
// opaque invocations disable reuse; symlink walks retain the full resolver path.
export class PathLookupBatch {
  pathStats?: { value: string; bytes: number; fields?: number } | undefined;
  readonly #directories = new Map<string, ResolvedFusePath>();
  #bytes = 0;
  #revision: number | undefined;

  constructor(readonly lookup: PathLookup, readonly fs: FuseFileSystem, readonly signal: AbortSignal) {
    this.#revision = lookup.revision;
  }

  async close(): Promise<void> {
    this.pathStats = undefined;
    const directories = [...this.#directories.values()];
    this.#directories.clear();
    this.#bytes = 0;
    const results = await Promise.allSettled(directories.map(directory => directory.forget()));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }

  async resolve(path: string): Promise<ResolvedFusePath | undefined> {
    const { fs, signal } = this;
    signal.throwIfAborted();
    const revision = this.lookup.revision;
    if (revision !== this.#revision) {
      await this.close();
      this.#revision = revision;
    }
    if (this.lookup.hasMiss(path)) return undefined;
    try {
      const options = { signal };
      // Admit the complete operand before resolving a child relative to its parent.
      // The full resolver reports invalid operands and preserves their diagnostics.
      const bytes = shellValueByteLength(path);
      if (revision === undefined || !path.startsWith("/") || path.endsWith("/")
        || bytes > (fs.pathLimits?.maxPathBytes ?? Infinity)
        || path.split("/").filter(Boolean).length > (fs.pathLimits?.maxPathComponents ?? Infinity)) {
        return await resolveFusePath(fs, path, options);
      }
      const separator = path.lastIndexOf("/");
      const directory = path.slice(0, separator) || "/";
      const name = path.slice(separator + 1);
      const directoryBytes = shellValueByteLength(directory) + 64;
      if (directoryBytes > maxCacheBytes || name === "." || name === "..") return await resolveFusePath(fs, path, options);
      let parent = this.#directories.get(directory);
      if (!parent) {
        parent = await resolveFusePath(fs, directory, options);
        if (parent.attr.type !== "directory" || new TextDecoder().decode(parent.canonicalPath.bytes()) !== directory
          || revision !== this.lookup.revision) {
          await parent.forget();
          return await resolveFusePath(fs, path, options);
        }
        if (this.#directories.size >= maxCacheEntries || this.#bytes + directoryBytes > maxCacheBytes) {
          try { await this.close(); }
          catch (error) { await parent.forget(); throw error; }
        }
        this.#directories.set(directory, parent);
        this.#bytes += directoryBytes;
      }
      const entry = await resolveFusePath(fs, name, { ...options, root: parent.ino, followFinal: false });
      if (entry.attr.type !== "symlink") return entry;
      await entry.forget();
      return await resolveFusePath(fs, path, options);
    } catch (error) {
      signal.throwIfAborted();
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      this.lookup.remember(path, false, revision);
      return undefined;
    }
  }
}

export function* pathTargets(name: string, path: string | undefined, limits: Required<Pick<ShellLimits, "maxExpansionBytes" | "maxExpansionFields" | "maxPathComponents">>, signal: AbortSignal, fail: (limit: keyof ShellLimits) => never, batch?: PathLookupBatch): Generator<string> {
  signal.throwIfAborted();
  let stats = batch?.pathStats;
  if (stats?.value !== path) stats = undefined;
  if (path !== undefined) {
    stats ??= { value: path, bytes: shellValueByteLength(path) };
    if (stats.bytes > limits.maxExpansionBytes) fail("maxExpansionBytes");
    if (batch) batch.pathStats = stats;
  }
  if (name.includes("/") || path === undefined) {
    if (limits.maxExpansionFields < 1) fail("maxExpansionFields");
    yield name;
    return;
  }
  let fields = stats!.fields;
  if (fields === undefined) {
    fields = 1;
    for (let separator = path.indexOf(":"); separator >= 0; separator = path.indexOf(":", separator + 1)) {
      signal.throwIfAborted();
      if (++fields > limits.maxExpansionFields) fail("maxExpansionFields");
    }
    stats!.fields = fields;
  }
  if (fields > limits.maxExpansionFields) fail("maxExpansionFields");
  let start = 0;
  let consulted = 0;
  while (start <= path.length) {
    signal.throwIfAborted();
    if (consulted >= limits.maxPathComponents) fail("maxPathComponents");
    consulted++;
    const end = path.indexOf(":", start);
    const component = path.slice(start, end < 0 ? path.length : end);
    yield `${component || "."}${component.endsWith("/") ? "" : "/"}${name}`;
    if (end < 0) return;
    start = end + 1;
  }
}
