import { FsError, isFsError } from "../contracts/errors.js";
import { finishCleanup } from "../contracts/cleanup.js";
import type { ReadDirectoryOptions, ReadFileOptions, ReadStreamOptions, WriteFileOptions } from "../contracts/filesystem.js";
import type { FuseCreatedEntry, FuseDirectoryEntry, FuseDirectoryHandle, FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode, FusePath, ResolvedFusePath, ResolveFusePathOptions } from "../contracts/fuse.js";
import { BytePath } from "../contracts/object.js";

function fail(code: "EINVAL" | "ENOENT" | "ENOTDIR" | "ENAMETOOLONG" | "ELOOP" | "EFBIG" | "EIO" | "EACCES", syscall: string): never {
  throw new FsError(code, { syscall });
}
function pathBytes(path: FusePath): Uint8Array {
  if (typeof path !== "string") {
    try { return BytePath.prototype.bytes.call(path); }
    catch (error) {
      if (error instanceof TypeError) fail("EINVAL", "resolve");
      throw error;
    }
  }
  if (path.includes("\0")) fail("EINVAL", "resolve");
  const encoded = new TextEncoder().encode(path);
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoded) !== path) fail("EINVAL", "resolve");
  return encoded;
}
function components(bytes: Uint8Array): Uint8Array[] {
  const result: Uint8Array[] = [];
  let start = 0;
  for (let end = 0; end <= bytes.length; end++) {
    if (end !== bytes.length && bytes[end] !== 47) continue;
    if (end !== start) result.push(bytes.slice(start, end));
    start = end + 1;
  }
  return result;
}
function admitPath(fs: FuseFileSystem, bytes: number, count: number): void {
  if (bytes > (fs.pathLimits?.maxPathBytes ?? Infinity) || count > (fs.pathLimits?.maxPathComponents ?? Infinity)) fail("ENAMETOOLONG", "resolve");
}

/** Resolve relative to a retained root. Symlinks expand before dotdot. */
export async function resolveFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}): Promise<ResolvedFusePath> {
  options.signal?.throwIfAborted();
  const bytes = pathBytes(path);
  if (!bytes.length) fail("ENOENT", "resolve");
  if (bytes.includes(0)) fail("EINVAL", "resolve");
  return walkFusePath(fs, bytes, options);
}

async function walkFusePath(fs: FuseFileSystem, bytes: Uint8Array, options: ResolveFusePathOptions,
  missing?: (parent: FuseInode, name: Uint8Array) => Promise<FuseEntry>): Promise<ResolvedFusePath> {
  const { signal, followFinal, root: retainedRoot } = options;
  const controls = signal === undefined ? {} : { signal };
  let pending = components(bytes);
  let pathUnits = bytes.length, pathComponents = pending.length;
  admitPath(fs, pathUnits, pathComponents);
  let requireDirectory = bytes[bytes.length - 1] === 47;
  const root = retainedRoot ?? fs.root;
  const rootEntry = { ino: root, attr: await fs.getattr(root, undefined, controls) };
  signal?.throwIfAborted();
  const chain: FuseEntry[] = [rootEntry];
  const names: Uint8Array[] = [];
  let boundary: FuseInode | undefined;
  let boundaryIndex = -1;
  const owned: FuseInode[] = [];
  let forgotten: Promise<void> | undefined;
  const forget = () => forgotten ??= (async () => {
    const results = await Promise.allSettled(owned.reverse().map(ino => {
      try { return fs.forget(ino, 1); }
      catch (error) { return Promise.reject(error); }
    }));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  })();
  let followed = 0;
  try {
    while (pending.length) {
      signal?.throwIfAborted();
      const parent = chain[chain.length - 1]!;
      if (parent.attr.type !== "directory") fail("ENOTDIR", "resolve");
      const name = pending.shift()!;
      if (name[0] === 46 && (name.length === 1 || (name.length === 2 && name[1] === 46))) {
        await fs.access(parent.ino, 1, controls);
        signal?.throwIfAborted();
        if (name.length === 2) {
          if (boundary !== undefined && chain.length - 1 === boundaryIndex) fail("EACCES", "resolve");
          if (chain.length > 1) { chain.pop(); names.pop(); }
        }
        continue;
      }
      let entry: FuseEntry;
      try { entry = await fs.lookup(parent.ino, name, controls); }
      catch (error) {
        if (!missing || pending.length || requireDirectory || !isFsError(error, "ENOENT")) throw error;
        entry = await missing(parent.ino, name);
      }
      owned.push(entry.ino);
      signal?.throwIfAborted();
      if (boundary !== undefined && entry.boundary !== boundary) fail("EACCES", "resolve");
      if (entry.attr.type === "symlink" && (pending.length > 0 || requireDirectory || followFinal !== false)) {
        if (++followed > 40) fail("ELOOP", "resolve");
        if (boundary === undefined && entry.boundary !== undefined) {
          boundary = entry.boundary;
          boundaryIndex = chain.findIndex(ancestor => ancestor.ino === boundary);
        }
        const target = await fs.readlink(entry.ino, controls);
        signal?.throwIfAborted();
        if (!(target instanceof Uint8Array) || target.includes(0)) fail("EIO", "readlink");
        if (!target.length) fail("ENOENT", "resolve");
        if (!pending.length && target[target.length - 1] === 47) requireDirectory = true;
        if (target[0] === 47) {
          chain.length = Math.max(0, boundaryIndex) + 1;
          names.length = chain.length - 1;
        }
        const next = components(target);
        pathUnits += target.length;
        pathComponents += next.length;
        admitPath(fs, pathUnits, pathComponents);
        pending = [...next, ...pending];
      } else {
        chain.push(entry); names.push(name);
      }
    }
    const entry = chain[chain.length - 1]!;
    if (requireDirectory) {
      if (entry.attr.type !== "directory") fail("ENOTDIR", "resolve");
      await fs.access(entry.ino, 1, controls);
    }
    signal?.throwIfAborted();
    const canonical = new Uint8Array(names.reduce((length, name) => length + name.length + 1, 0) || 1);
    canonical[0] = 47;
    let offset = 0;
    for (const name of names) { canonical[offset++] = 47; canonical.set(name, offset); offset += name.length; }
    return { ...entry, canonicalPath: new BytePath(canonical), forget };
  } catch (error) {
    await finishCleanup(forget, true);
    throw error;
  }
}

/** Create/open through the same retained symlink walk used by reads. Cleanup
 * owns the entire walk and the independently acquired file handle. */
export async function openFuseFile(fs: FuseFileSystem, path: FusePath,
  options: WriteFileOptions & { readonly root?: FuseInode } = {}): Promise<FuseCreatedEntry & { release(): Promise<void> }> {
  const { signal, root, mode, flag = "w" } = options;
  signal?.throwIfAborted();
  if (!["w", "wx", "a", "ax"].includes(flag)) throw new FsError("EINVAL");
  if (!fs.create || flag === "w" && !fs.setattr) throw new FsError("ENOTSUP");
  const bytes = pathBytes(path);
  if (!bytes.length) fail("ENOENT", "open");
  if (bytes.includes(0)) fail("EINVAL", "open");
  const exclusive = flag === "wx" || flag === "ax";
  let created: FuseCreatedEntry | undefined;
  let resolved: ResolvedFusePath | undefined;
  let fh: FuseFileHandle | undefined;
  let releasing: Promise<void> | undefined;
  const release = () => releasing ??= (async () => {
    const results = await Promise.allSettled([
      ...(fh === undefined ? [] : [Promise.resolve().then(() => fs.release(created?.ino ?? resolved!.ino, fh!))]),
      ...(resolved === undefined ? [] : [Promise.resolve().then(() => resolved!.forget())]),
    ]);
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  })();
  try {
    resolved = await walkFusePath(fs, bytes, { ...(signal === undefined ? {} : { signal }),
      ...(root === undefined ? {} : { root }), followFinal: !exclusive }, async (parent, name) => {
      created = await fs.create!(parent, name, { flag, access: "write", ...(mode === undefined ? {} : { mode }), ...(signal === undefined ? {} : { signal }) });
      fh = created.fh;
      return created;
    });
    if (created) return { ...created, release };
    if (exclusive) throw new FsError("EEXIST");
    fh = await fs.open(resolved.ino, { access: "write", ...(resolved.attr.type === "character" ? { special: "character" } : {}), ...(signal === undefined ? {} : { signal }) });
    const attr = flag === "w" && resolved.attr.type === "file"
      ? await fs.setattr!(resolved.ino, { size: 0n }, fh, options) : await fs.getattr(resolved.ino, fh, options);
    return { ...resolved, attr, fh, creation: flag === "w" && attr.type === "file" ? "truncated" : "opened", release };
  } catch (error) { await finishCleanup(release, true); throw error; }
}

/** Whole-file writes may expose settled prefixes, just like POSIX writeFile.
 * Conditional atomic replacement uses publish(), never this convenience API. */
export async function writeFuseFile(fs: FuseFileSystem, path: FusePath, bytes: Uint8Array,
  options: WriteFileOptions & { readonly root?: FuseInode } = {}): Promise<void> {
  if (!(bytes instanceof Uint8Array)) throw new FsError("EINVAL");
  const owned = new Uint8Array(bytes), controls = { ...options };
  const append = controls.flag === "a" || controls.flag === "ax";
  if (append ? !fs.append : !fs.write) throw new FsError("ENOTSUP");
  const file = await openFuseFile(fs, path, controls);
  let failed = false;
  try {
    let offset = 0;
    while (offset < owned.length) {
      controls.signal?.throwIfAborted();
      const chunk = owned.subarray(offset, Math.min(owned.length, offset + 65536));
      const count = append ? await fs.append!(file.ino, file.fh, chunk, controls)
        : await fs.write!(file.ino, file.fh, BigInt(offset), chunk, controls);
      if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new FsError("EIO");
      offset += count;
    }
    if (fs.flush) await fs.flush(file.ino, file.fh, controls);
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(file.release, failed); }
}

function nonnegative(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }

async function* readChunks(fs: FuseFileSystem, path: FusePath, options: ReadStreamOptions, maxBytes: number, wholeFile: boolean): AsyncGenerator<Uint8Array> {
  const { signal } = options;
  const controls = signal === undefined ? {} : { signal };
  signal?.throwIfAborted();
  const start = options.start ?? 0;
  const end = options.endExclusive ?? Number.MAX_SAFE_INTEGER;
  const chunkSize = options.chunkSize ?? 65536;
  if (!nonnegative(start) || !nonnegative(end) || end < start || !nonnegative(chunkSize) || chunkSize === 0) fail("EINVAL", "readStream");
  const resolved = await resolveFusePath(fs, path, controls);
  let fh: FuseFileHandle | undefined;
  let failed = false;
  try {
    signal?.throwIfAborted();
    fh = await fs.open(resolved.ino, { access: "read", ...(resolved.attr.type === "character" ? { special: "character" } : {}), ...(signal === undefined ? {} : { signal }) });
    signal?.throwIfAborted();
    const attr = await fs.getattr(resolved.ino, fh, controls);
    signal?.throwIfAborted();
    if (maxBytes !== Infinity && attr.size > BigInt(maxBytes)) fail("EFBIG", "readFile");
    const needsCharacterBound = wholeFile && maxBytes === Infinity && attr.type === "character";
    let position = BigInt(start), total = 0;
    while (position < BigInt(end)) {
      signal?.throwIfAborted();
      const maximum = Math.min(needsCharacterBound ? 1 : chunkSize, Number(BigInt(end) - position), maxBytes === Infinity ? Infinity : maxBytes - total + 1);
      const chunk = await fs.read(resolved.ino, fh, position, maximum, controls);
      signal?.throwIfAborted();
      if (!(chunk instanceof Uint8Array) || chunk.byteLength > maximum) fail("EIO", "read");
      if (!chunk.byteLength) break;
      if (needsCharacterBound) throw new FsError("EFBIG", { syscall: "readFile",
        message: "whole-file character input requires a finite maxBytes; use readFuseFileStream for streaming input" });
      if (chunk.byteLength > maxBytes - total) fail("EFBIG", "readFile");
      total += chunk.byteLength;
      position += BigInt(chunk.byteLength);
      yield chunk;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await finishCleanup(async () => {
      let releaseFailed = false;
      try { if (fh !== undefined) await fs.release(resolved.ino, fh); }
      catch (error) { releaseFailed = true; throw error; }
      finally { await finishCleanup(resolved.forget, releaseFailed); }
    }, failed);
  }
}

/** Bounded positioned reads; early iterator return releases handles and lookups. */
export function readFuseFileStream(fs: FuseFileSystem, path: FusePath, options: ReadStreamOptions = {}): AsyncGenerator<Uint8Array> {
  return readChunks(fs, path, { ...options }, Infinity, false);
}

export async function readFuseFile(fs: FuseFileSystem, path: FusePath, options: ReadFileOptions = {}): Promise<Uint8Array> {
  const signal = options.signal;
  signal?.throwIfAborted();
  const controls = signal === undefined ? {} : { signal };
  const maximum = options.maxBytes ?? Infinity;
  if (maximum !== Infinity && !nonnegative(maximum)) fail("EINVAL", "readFile");
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of readChunks(fs, path, controls, maximum, true)) {
    const owned = new Uint8Array(chunk);
    chunks.push(owned);
    length += owned.length;
  }
  if (chunks.length === 1) return chunks[0]!;
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}


async function* directoryEntries(fs: FuseFileSystem, path: FusePath, options: ReadDirectoryOptions): AsyncGenerator<FuseDirectoryEntry> {
  const { signal } = options;
  const controls = signal === undefined ? {} : { signal };
  signal?.throwIfAborted();
  const limit = options.maxEntries ?? Infinity;
  if (limit !== Infinity && !nonnegative(limit)) fail("EINVAL", "readdir");
  const resolved = await resolveFusePath(fs, path, controls);
  let dh: FuseDirectoryHandle | undefined;
  let failed = false;
  try {
    signal?.throwIfAborted();
    dh = await fs.opendir(resolved.ino, controls);
    signal?.throwIfAborted();
    let offset = 0n, count = 0;
    // Brent's cycle detector retains one cookie, independent of directory size.
    let anchor = 0n, distance = 0n, power = 1n;
    while (true) {
      const maximum = Math.min(128, limit === Infinity ? Infinity : limit - count + 1);
      signal?.throwIfAborted();
      const page = await fs.readdir(resolved.ino, dh, offset, maximum, controls);
      signal?.throwIfAborted();
      if (!page || !Array.isArray(page.entries) || typeof page.eof !== "boolean"
        || page.entries.length > maximum || page.entries.length === 0 && !page.eof) fail("EIO", "readdir");
      const eof = page.eof;
      for (const entry of page.entries) {
        signal?.throwIfAborted();
        if (entry === null || typeof entry !== "object") fail("EIO", "readdir");
        const { name, type, nextOffset } = entry;
        if (!(name instanceof Uint8Array) || !name.length || name.includes(0) || name.includes(47)
          || name[0] === 46 && (name.length === 1 || name.length === 2 && name[1] === 46)
          || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(type)
          || typeof nextOffset !== "bigint" || nextOffset <= 0n || nextOffset > 0xffffffffffffffffn
          || nextOffset === offset) fail("EIO", "readdir");
        if (count === limit) fail("EFBIG", "readdir");
        if (nextOffset === anchor) fail("EIO", "readdir");
        if (++distance === power) {
          anchor = nextOffset; distance = 0n;
          if (power < 0x10000000000000000n) power *= 2n;
        }
        count++;
        offset = nextOffset;
        yield { name: new Uint8Array(name), type, nextOffset };
      }
      if (eof) return;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await finishCleanup(async () => {
      let releaseFailed = false;
      try { if (dh !== undefined) await fs.releasedir(resolved.ino, dh); }
      catch (error) { releaseFailed = true; throw error; }
      finally { await finishCleanup(resolved.forget, releaseFailed); }
    }, failed);
  }
}

/** Lazy bounded pages. The optional entry cap applies to the whole enumeration. */
export function iterateFuseDirectory(fs: FuseFileSystem, path: FusePath, options: ReadDirectoryOptions = {}): AsyncGenerator<FuseDirectoryEntry> {
  return directoryEntries(fs, path, { ...options });
}

/** Collect one native directory, refusing explicit cap overflow before growth. */
export async function readFuseDirectory(fs: FuseFileSystem, path: FusePath, options: ReadDirectoryOptions = {}): Promise<FuseDirectoryEntry[]> {
  const entries: FuseDirectoryEntry[] = [];
  for await (const entry of iterateFuseDirectory(fs, path, options)) entries.push(entry);
  return entries;
}
