import { FsError, isFsError, toFsError } from "../contracts/errors.js";
import { finishCleanup } from "../contracts/cleanup.js";
import { composeAbortSignals, type AbortSignalScope } from "../contracts/abort.js";
import type { ReadDirectoryOptions, ReadFileOptions, ReadStreamOptions, WriteFileOptions } from "../contracts/filesystem.js";
import type { FuseIoFlag, FuseAncestorBinding, FuseFollowConfirmation, FuseCreatedEntry, FuseDirectoryCreation, FuseDirectoryEntry, FuseDirectoryHandle, FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode, FusePath, FuseStat, FuseReleaseOptions, ResolvedFusePath, ResolveFusePathOptions } from "../contracts/fuse.js";
import { readBytes, toByteSource, type ByteSource } from "../contracts/io.js";
import { BytePath } from "../contracts/object.js";
import { budgetKey, traversalScopeKey, type TraversalOptions } from "../platform/transport-budget.js";
import { copyFuseStat } from "./fuse-stat.js";
import { fuseQuotaCensus } from "./fuse-atomic.js";
const arrayType = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get!;
const byteLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength")!.get!;

function fail(code: "EINVAL" | "ENOENT" | "ENOTDIR" | "ENAMETOOLONG" | "ELOOP" | "EFBIG" | "EIO" | "EACCES", syscall: string, path?: FusePath): never {
  throw new FsError(code, { syscall, ...(typeof path === "string" ? { path } : {}) });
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
function absoluteComponents(names: readonly Uint8Array[], trailingSlash = false): Uint8Array {
  const length = names.reduce((total, name) => total + name.length + 1, 0);
  const bytes = new Uint8Array((length || 1) + (trailingSlash && length ? 1 : 0));
  bytes[0] = 47;
  let offset = 0;
  for (const name of names) { bytes[offset++] = 47; bytes.set(name, offset); offset += name.length; }
  if (trailingSlash) bytes[bytes.length - 1] = 47;
  return bytes;
}
function admitPath(fs: FuseFileSystem, bytes: number, count: number, options: ResolveFusePathOptions): void {
  for (const limits of [fs.pathLimits, options.pathLimits]) {
    if (bytes > (limits?.maxPathBytes ?? Infinity) || count > (limits?.maxPathComponents ?? Infinity)) fail("ENAMETOOLONG", "resolve");
  }
}

/** Resolve relative to a retained root. Symlinks expand before dotdot. */
export async function resolveFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}): Promise<ResolvedFusePath> {
  options.signal?.throwIfAborted();
  try {
    const bytes = pathBytes(path);
    if (!bytes.length) fail("ENOENT", "resolve");
    if (bytes.includes(0)) fail("EINVAL", "resolve");
    return await walkFusePath(fs, bytes, options);
  } catch (error) {
    if (isFsError(error)) options.signal?.throwIfAborted();
    if (typeof path === "string" && isFsError(error) && error.path === undefined) {
      const annotated = toFsError(error, { path });
      annotated.message = `${error.message} '${path}'`;
      throw annotated;
    }
    throw error;
  }
}

export async function statFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}): Promise<FuseStat> {
  const metadata: ChildStat = { stat: undefined };
  let entry: ResolvedFusePath | undefined;
  try { entry = await walkFusePath(fs, path, options, metadata); }
  catch (error) {
    if (isFsError(error)) options.signal?.throwIfAborted();
    if (typeof path === "string" && isFsError(error) && error.path === undefined) {
      const annotated = toFsError(error, { path });
      annotated.message = `${error.message} '${path}'`;
      throw annotated;
    }
    throw error;
  }
  if (!entry) return metadata.stat!;
  try { return entry.attr; }
  finally { await entry.forget(); }
}

/** Observe children of a directory in batches, without following them.
 * undefined marks a name the caller must observe with statFusePath, which
 * also reports its error. Directories reached through symlinks are not
 * batched: their children keep per-path follow confirmation. */
export async function statFuseChildren(fs: FuseFileSystem, directory: string, names: readonly string[], options: { readonly signal?: AbortSignal } = {}): Promise<(FuseStat | undefined)[]> {
  const stats: (FuseStat | undefined)[] = [];
  const statChildren = fs.statChildren;
  if (!statChildren || !names.length) return names.map(() => undefined);
  let parent: ResolvedFusePath;
  try { parent = await resolveFusePath(fs, directory, options); }
  catch (error) { options.signal?.throwIfAborted(); if (!isFsError(error)) throw error; return names.map(() => undefined); }
  let failed = false;
  try {
    if (new TextDecoder().decode(parent.canonicalPath.bytes()) !== directory) return names.map(() => undefined);
    const encoder = new TextEncoder();
    for (let start = 0; start < names.length; start += 1000) {
      const batch = names.slice(start, start + 1000).map(name => encoder.encode(name));
      let page: readonly (FuseStat | FsError)[] | undefined;
      // Per-path stat reproduces each child's own error; a timeout would only repeat.
      try { page = await statChildren.call(fs, parent.ino, batch, options); }
      catch (error) { options.signal?.throwIfAborted(); if (!isFsError(error) || isFsError(error, "ETIMEDOUT")) throw error; }
      options.signal?.throwIfAborted();
      if (page?.length !== batch.length) page = undefined;
      for (let index = 0; index < batch.length; index++) {
        const stat = page?.[index];
        stats.push(!stat || stat instanceof FsError || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(stat.type)
          || typeof stat.size !== "bigint" || stat.size < 0n ? undefined : copyFuseStat(stat));
      }
    }
    return stats;
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(parent.forget, failed); }
}

export async function realpathFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}): Promise<string> {
  const entry = await resolveFusePath(fs, path, options);
  let failed = false;
  try {
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(entry.canonicalPath.bytes()); }
    catch (cause) { throw new FsError("ENOTSUP", { syscall: "realpath", cause, message: "path cannot be represented as UTF-8" }); }
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(entry.forget, failed); }
}

export async function readlinkFusePath(fs: FuseFileSystem, path: FusePath, options: ResolveFusePathOptions = {}): Promise<string> {
  const entry = await resolveFusePath(fs, path, { ...options, followFinal: false });
  let failed = false;
  try {
    const readlink = fs.readlink;
    options.signal?.throwIfAborted();
    if (entry.attr.type !== "symlink") fail("EINVAL", "readlink");
    const target = await readlink.call(fs, entry.ino, options);
    try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(target); }
    catch (cause) { throw new FsError("ENOTSUP", { syscall: "readlink", cause, message: "link target cannot be represented as UTF-8" }); }
  } catch (error) { failed = true; throw error; }
  finally { await finishCleanup(entry.forget, failed); }
}

export async function accessFusePath(fs: FuseFileSystem, path: FusePath, mask = 0, options: ResolveFusePathOptions = {}): Promise<void> {
  const entry = await resolveFusePath(fs, path, options);
  let failed = false;
  try {
    const access = fs.access;
    options.signal?.throwIfAborted();
    await access.call(fs, entry.ino, mask, options);
  }
  catch (error) { failed = true; throw error; }
  finally { await finishCleanup(entry.forget, failed); }
}

export interface FusePublicationTarget {
  readonly canonicalPath: BytePath;
  readonly parent: FuseInode;
  readonly name: Uint8Array;
  readonly entry?: FuseEntry;
  readonly ancestors: readonly FuseAncestorBinding[];
  forget(): Promise<void>;
}

/** Follow output aliases without creating the final entry. Both existing and
 * absent targets retain every observed binding until publication completes. */
export async function resolveFusePublicationTarget(fs: FuseFileSystem, path: FusePath,
  options: ResolveFusePathOptions = {}): Promise<FusePublicationTarget> {
  options.signal?.throwIfAborted();
  const bytes = pathBytes(path);
  if (!bytes.length) fail("ENOENT", "resolve");
  if (bytes.includes(0)) fail("EINVAL", "resolve");
  try {
    return await walkFusePath(fs, bytes, options, "target");
  } catch (error) {
    // Keep publication's original failure if cancellation coincides with it.
    if (!options.signal?.aborted && typeof path === "string" && isFsError(error) && error.path === undefined) {
      const annotated = toFsError(error, { path });
      annotated.message = `${error.message} '${path}'`;
      throw annotated;
    }
    throw error;
  }
}

const absolutePrefixKey = Symbol("rooted symlink prefix");
type LayerWalkOptions = ResolveFusePathOptions & { [absolutePrefixKey]?: Uint8Array };

export function resolveOwningLayerOperand(fs: FuseFileSystem, proof: FuseFollowConfirmation, root: FuseInode,
  controls: ResolveFusePathOptions): Promise<ResolvedFusePath | FusePublicationTarget> {
  const options: LayerWalkOptions = { ...controls, followFinal: proof.followFinal,
    ...(proof.confined || root !== fs.root ? { root } : {}),
    ...(proof.absolutePrefix ? { [absolutePrefixKey]: proof.absolutePrefix } : {}) };
  return proof.allowMissing ? walkFusePath(fs, proof.operand, options, "target") : walkFusePath(fs, proof.operand, options);
}

type ChildRead = { maxBytes: number; stream?: boolean; bytes?: Uint8Array };
type ChildStat = { stat: FuseStat | undefined };
type ChildDirectory = { maxEntries: number; entries?: readonly FuseDirectoryEntry[] };
type ChildWrite = { bytes: Uint8Array; mode?: number };
type CreateDirectory = {
  mkdir(parent: FuseEntry, name: Uint8Array, remaining: number, ancestors: readonly FuseAncestorBinding[]): Promise<FuseDirectoryCreation>;
};

export async function walkFusePath(fs: FuseFileSystem, path: FusePath | Uint8Array, options: ResolveFusePathOptions,
  missing: ((parent: FuseInode, name: Uint8Array) => Promise<FuseEntry>) | undefined, write: ChildWrite): Promise<ResolvedFusePath | undefined>;
export async function walkFusePath(fs: FuseFileSystem, path: FusePath | Uint8Array, options: ResolveFusePathOptions,
  read: ChildRead | ChildStat | ChildDirectory): Promise<ResolvedFusePath | undefined>;
export async function walkFusePath(fs: FuseFileSystem, path: FusePath | Uint8Array, options: ResolveFusePathOptions,
  missing: "target"): Promise<FusePublicationTarget>;
export async function walkFusePath(fs: FuseFileSystem, path: FusePath | Uint8Array, options: ResolveFusePathOptions,
  missing: "optional" | "mkdir"): Promise<ResolvedFusePath | FsError>;
export async function walkFusePath(fs: FuseFileSystem, path: FusePath | Uint8Array, options: ResolveFusePathOptions,
  missing?: CreateDirectory | ((parent: FuseInode, name: Uint8Array) => Promise<FuseEntry>)): Promise<ResolvedFusePath>;
export async function walkFusePath(fs: FuseFileSystem, path: FusePath | Uint8Array, options: ResolveFusePathOptions,
  missing?: CreateDirectory | ChildRead | ChildStat | ChildDirectory | "target" | "optional" | "mkdir" | ((parent: FuseInode, name: Uint8Array) => Promise<FuseEntry>), write?: ChildWrite): Promise<ResolvedFusePath | FusePublicationTarget | FsError | undefined> {
  const creation = typeof missing === "object" && "mkdir" in missing ? missing : undefined;
  const read = typeof missing === "object" && "maxBytes" in missing ? missing : undefined;
  const metadata = typeof missing === "object" && "stat" in missing ? missing : undefined;
  const directory = typeof missing === "object" && "maxEntries" in missing ? missing : undefined;
  if (typeof missing === "object") missing = undefined;
  const { signal, followFinal, [absolutePrefixKey]: absolutePrefix } = options as LayerWalkOptions;
  const retainedRoot = Object.prototype.hasOwnProperty.call(options, "root") ? options.root : undefined;
  signal?.throwIfAborted();
  const bytes = path instanceof Uint8Array ? path : pathBytes(path);
  if (!bytes.length) {
    if (missing === "optional" || missing === "mkdir") return new FsError("ENOENT", { syscall: "resolve" });
    fail("ENOENT", "resolve");
  }
  if (bytes.includes(0)) fail("EINVAL", "resolve");
  const deadlines: NonNullable<TraversalOptions[typeof traversalScopeKey]> = new Map();
  const controls = { ...(options.pathLimits === undefined ? {} : { pathLimits: options.pathLimits }), ...(options.removal === undefined ? {} : { removal: options.removal }), [budgetKey]: Reflect.get(options, budgetKey), [fuseQuotaCensus]: Reflect.get(options, fuseQuotaCensus), [traversalScopeKey]: deadlines, ...(signal === undefined ? {} : { signal }) };
  let pending = components(bytes);
  let pendingIndex = 0;
  let pathUnits = bytes.length, pathComponents = pending.length;
  admitPath(fs, pathUnits, pathComponents, options);
  let requireDirectory = bytes[bytes.length - 1] === 47;
  const root = retainedRoot ?? fs.root;
  const chain: (Omit<FuseEntry, "attr"> & { attr?: FuseStat })[] = [{ ino: root }];
  const names: Uint8Array[] = [];
  let boundary: FuseInode | undefined;
  let boundaryIndex = -1;
  const owned: FuseInode[] = [];
  const ancestors: FuseAncestorBinding[] = [];
  let forgotten: Promise<void> | undefined;
  const forget = () => forgotten ??= (async () => {
    const results = await Promise.allSettled(owned.reverse().map(ino => {
      try { return fs.forget(ino, 1); }
      catch (error) { return Promise.reject(error); }
    }));
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  })();
  const follows: Array<{ start: number; proof: Omit<FuseFollowConfirmation, "canonical"> }> = [];
  const confirmFollows = async (absent?: Uint8Array, remaining?: number) => {
    for (const { start, proof } of follows) {
      signal?.throwIfAborted();
      const confirm = fs.confirmFollow;
      signal?.throwIfAborted();
      if (confirm) await confirm.call(fs, { ...proof,
        ...(remaining === undefined ? {} : { operand: absoluteComponents(components(proof.operand).slice(0, remaining ? -remaining : undefined)) }), canonical: absoluteComponents(absent
        ? [...names.slice(start), absent] : names.slice(start)), allowMissing: absent !== undefined && proof.allowMissing }, controls);
    }
    signal?.throwIfAborted();
  };
  let createdFinalDirectory = false;
  let followed = 0;
  let missingDepth = 0;
  let missingDirectory: FsError | undefined;
  let boundaryDenied = false;
  const expansions: { ino: FuseInode; parent: FuseInode; remaining: number }[] = [];
  try {
    if (directory && pendingIndex === pending.length) {
      const readdirChild = fs.readdirChild;
      signal?.throwIfAborted();
      if (readdirChild) {
        let unsupported = false;
        try { directory.entries = await readdirChild.call(fs, root, undefined, directory.maxEntries, controls); }
        catch (error) {
          signal?.throwIfAborted();
          if (!isFsError(error, "ENOTSUP")) throw error;
          unsupported = true;
        }
        signal?.throwIfAborted();
        if (!unsupported) { await forget(); return; }
      }
    }
    while (pendingIndex < pending.length) {
      while (expansions.length && pending.length - pendingIndex <= expansions[expansions.length - 1]!.remaining) expansions.pop();
      signal?.throwIfAborted();
      const name = pending[pendingIndex++]!;
      if (missingDepth) {
        if (name.length === 2 && name[0] === 46 && name[1] === 46) missingDepth--;
        else if (!(name.length === 1 && name[0] === 46)) missingDepth++;
        continue;
      }
      const parent = chain[chain.length - 1]!;
      const dot = name[0] === 46 && (name.length === 1 || (name.length === 2 && name[1] === 46));
      if (dot && !parent.attr) {
        const getattr = fs.getattr;
        signal?.throwIfAborted();
        parent.attr = await getattr.call(fs, parent.ino, undefined, controls);
        signal?.throwIfAborted();
      }
      // Lookup checks the parent's type and search authority for ordinary names.
      if (parent.attr && parent.attr.type !== "directory") fail("ENOTDIR", "resolve");
      if (dot) {
        const access = fs.access;
        signal?.throwIfAborted();
        await access.call(fs, parent.ino, 1, controls);
        signal?.throwIfAborted();
        if (name.length === 2) {
          if (retainedRoot !== undefined && chain.length === 1 || boundary !== undefined && chain.length - 1 === boundaryIndex) {
            boundaryDenied = true;
            fail("EACCES", "resolve");
          }
          if (chain.length > 1) { chain.pop(); names.pop(); }
        }
        continue;
      }
      if (metadata && pendingIndex === pending.length && !requireDirectory && !followed) {
        const statChild = fs.statChild;
        signal?.throwIfAborted();
        if (statChild) {
          let stat: FuseStat | undefined;
          let unsupported = false;
          try { stat = await statChild.call(fs, parent.ino, name, controls); }
          catch (error) {
            signal?.throwIfAborted();
            if (!isFsError(error, "ENOTSUP")) throw error;
            unsupported = true;
          }
          signal?.throwIfAborted();
          if (!unsupported) {
            if (!stat || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(stat.type)
              || typeof stat.size !== "bigint" || stat.size < 0n) fail("EIO", "stat");
            if (stat.type !== "symlink" || followFinal === false) {
              metadata.stat = copyFuseStat(stat);
              signal?.throwIfAborted();
              await forget();
              signal?.throwIfAborted();
              return;
            }
          }
        }
      }
      if (directory && pendingIndex === pending.length && !requireDirectory && !followed) {
        const readdirChild = fs.readdirChild;
        signal?.throwIfAborted();
        if (readdirChild) {
          let unsupported = false;
          try { directory.entries = await readdirChild.call(fs, parent.ino, name, directory.maxEntries, controls); }
          catch (error) {
            signal?.throwIfAborted();
            if (!isFsError(error, "ENOTSUP")) throw error;
            unsupported = true;
          }
          signal?.throwIfAborted();
          if (!unsupported) { await forget(); signal?.throwIfAborted(); return; }
        }
      }
      if (read && pendingIndex === pending.length && !requireDirectory && !followed) {
        const readChild = fs.readChild;
        signal?.throwIfAborted();
        if (readChild) {
          let content!: Uint8Array;
          let unsupported = false;
          try { content = await readChild.call(fs, parent.ino, name, read.maxBytes, controls); }
          catch (error) {
            signal?.throwIfAborted();
            if (!isFsError(error, "ENOTSUP") && !(read.stream && isFsError(error, "EFBIG"))) throw error;
            unsupported = true;
          }
          signal?.throwIfAborted();
          if (!unsupported) {
            if (arrayType.call(content) !== "Uint8Array") fail("EIO", "readFile");
            if (byteLength.call(content) > read.maxBytes) fail("EFBIG", "readFile");
            await forget();
            signal?.throwIfAborted();
            read.bytes = content;
            return;
          }
        }
      }
      if (write && pendingIndex === pending.length && !requireDirectory && !followed) {
        const writeChild = fs.writeChild;
        signal?.throwIfAborted();
        if (writeChild) {
          let unsupported = false;
          try { await writeChild.call(fs, parent.ino, name, write.bytes, { ...controls, ...(write.mode === undefined ? {} : { mode: write.mode }) }); }
          catch (error) {
            signal?.throwIfAborted();
            if (!isFsError(error, "ENOTSUP")) throw error;
            unsupported = true;
          }
          if (!unsupported) { await forget(); return; }
        }
      }
      let entry: FuseEntry;
      let created: FuseDirectoryCreation | undefined;
      try {
        const lookup = fs.lookup;
        signal?.throwIfAborted();
        entry = await lookup.call(fs, parent.ino, name, controls);
      }
      catch (error) {
        // Only operand directories can be created by mkdir; missing link targets stay dangling.
        // Node reports a dangling operand prefix as ENOTDIR, but a final link as ENOENT.
        if ((missing === "mkdir" || creation) && (expansions[0]?.remaining ?? 0) > 0 && isFsError(error, "ENOENT")) {
          throw new FsError("ENOTDIR", { syscall: "mkdir" });
        }
        if (missing === "mkdir" && !expansions.length && isFsError(error, "ENOENT")) {
          missingDirectory ??= error;
          missingDepth = 1;
          continue;
        }
        if (creation && !expansions.length && isFsError(error, "ENOENT")) {
          signal?.throwIfAborted();
          // A missing root is not a directory that recursive mkdir may create.
          parent.attr ??= await fs.getattr(parent.ino, undefined, controls);
          if (parent.attr.type !== "directory") fail("ENOTDIR", "resolve");
          if (follows.length) await confirmFollows(name, pending.length - pendingIndex);
          follows.length = 0;
          try {
            entry = created = await creation.mkdir({ ...parent, attr: parent.attr }, name, pending.length - pendingIndex, ancestors);
            createdFinalDirectory = pendingIndex === pending.length;
          } catch (error) {
            signal?.throwIfAborted();
            if (!isFsError(error, "EEXIST")) throw error;
            // A competing creator may install a symlink. Follow it using this
            // walk's retained parents and boundary, just like an initial lookup.
            entry = await fs.lookup(parent.ino, name, controls);
            if (entry.attr.type !== "directory" && entry.attr.type !== "symlink") {
              owned.push(entry.ino);
              throw error;
            }
          }
        } else {
          if (!missing || missing === "optional" || missing === "mkdir" || pendingIndex < pending.length || requireDirectory || !isFsError(error, "ENOENT")) throw error;
          if (follows.length) await confirmFollows(name);
          if (missing === "target") {
            return { parent: parent.ino, name, canonicalPath: new BytePath(absoluteComponents([...names, name])), ancestors, forget };
          }
          follows.length = 0;
          entry = await missing(parent.ino, name);
        }
      }
      owned.push(entry.ino);
      if (created?.modeRestore) await created.modeRestore.restore();
      ancestors.push({ parent: parent.ino, name: name.slice(), ino: entry.ino });
      signal?.throwIfAborted();
      if (boundary !== undefined && entry.boundary !== boundary) {
        boundaryDenied = true;
        fail("EACCES", "resolve");
      }
      if (entry.attr.type === "symlink" && (pendingIndex < pending.length || requireDirectory || followFinal !== false)) {
        if (++followed > (options.maxSymlinks ?? 40)) fail("ELOOP", "resolve");
        if (expansions.some(active => active.ino === entry.ino && active.parent === parent.ino)) fail("ELOOP", "resolve");
        expansions.push({ ino: entry.ino, parent: parent.ino, remaining: pending.length - pendingIndex });
        if (boundary === undefined && entry.boundary !== undefined) {
          boundary = entry.boundary;
          boundaryIndex = chain.findIndex(ancestor => ancestor.ino === boundary);
        }
        const start = Math.max(0, boundaryIndex);
        const allowMissing = creation !== undefined || missing === "target" || typeof missing === "function";
        follows.push({ start, proof: { root: chain[start]!.ino, link: ancestors[ancestors.length - 1]!,
          operand: absoluteComponents([...names.slice(start), name, ...pending.slice(pendingIndex)], requireDirectory),
          ...(absolutePrefix ? { absolutePrefix } : {}), confined: retainedRoot !== undefined || boundary !== undefined,
          followFinal: followFinal !== false || requireDirectory || pendingIndex === pending.length, allowMissing } });
        const readlink = fs.readlink;
        signal?.throwIfAborted();
        let target = await readlink.call(fs, entry.ino, controls);
        signal?.throwIfAborted();
        if (!(target instanceof Uint8Array) || target.includes(0)) fail("EIO", "readlink");
        if (target[0] === 47 && absolutePrefix?.length) {
          if (!absolutePrefix.every((byte, index) => byte === target[index])
              || (target.length > absolutePrefix.length && target[absolutePrefix.length] !== 47)) fail("EACCES", "resolve");
          target = target.length === absolutePrefix.length ? Uint8Array.of(47) : target.subarray(absolutePrefix.length);
        }
        if (!target.length) fail("ENOENT", "resolve");
        if (pendingIndex === pending.length && target[target.length - 1] === 47) requireDirectory = true;
        if (target[0] === 47) {
          chain.length = Math.max(0, boundaryIndex) + 1;
          names.length = chain.length - 1;
        }
        const next = components(target);
        pathUnits += target.length;
        pathComponents += next.length;
        admitPath(fs, pathUnits, pathComponents, options);
        pending = [...next, ...pending.slice(pendingIndex)];
        pendingIndex = 0;
      } else {
        chain.push(entry); names.push(name);
      }
    }
    if (missingDirectory) throw missingDirectory;
    const last = chain[chain.length - 1]!;
    if (!last.attr) {
      const getattr = fs.getattr;
      signal?.throwIfAborted();
      last.attr = await getattr.call(fs, last.ino, undefined, controls);
      signal?.throwIfAborted();
    }
    const entry: FuseEntry = { ...last, attr: last.attr };
    if (requireDirectory) {
      if (entry.attr.type !== "directory") fail("ENOTDIR", "resolve");
      // Creating the final directory requires authority on its parent, even
      // when the requested mode denies search on the new directory itself.
      if (!createdFinalDirectory) {
        const access = fs.access;
        signal?.throwIfAborted();
        await access.call(fs, entry.ino, 1, controls);
      }
    }
    signal?.throwIfAborted();
    if (follows.length) await confirmFollows();
    const canonicalPath = new BytePath(absoluteComponents(names));
    if (missing === "target") {
      if (chain.length < 2) throw new FsError("EBUSY", { syscall: "resolve" });
      return { parent: chain[chain.length - 2]!.ino, name: names[names.length - 1]!, entry, canonicalPath, ancestors, forget };
    }
    return { ...entry, canonicalPath, ancestors, forget };
  } catch (error) {
    // Only boundary denial precedes creation; ordinary later failures retain earlier prefixes.
    const absence = missingDirectory && !boundaryDenied ? missingDirectory : error;
    if ((missing === "optional" || missing === "mkdir") && !signal?.aborted && isFsError(absence, "ENOENT")) {
      // Absence is a result before cleanup, so failed forgets stay observable.
      await forget();
      signal?.throwIfAborted();
      return absence;
    }
    await finishCleanup(forget, true);
    if (missing !== "target" && isFsError(error)) signal?.throwIfAborted();
    throw error;
  } finally {
    for (const deadline of deadlines.values()) deadline.dispose();
    deadlines.clear();
  }
}

/** Create/open through the same retained symlink walk used by reads. Cleanup
 * owns the entire walk and the independently acquired file handle. */
export interface OpenFuseFileOptions extends Omit<WriteFileOptions, "flag"> {
  /** Apply retained-handle controls before truncation or payload I/O. */
  readonly ioFlags?: ReadonlySet<FuseIoFlag>;
  readonly writeOperation?: "write" | "append";
  readonly synchronization?: "data" | "all";
  readonly flag: "r" | NonNullable<WriteFileOptions["flag"]>;
  /** Borrow a target resolved on this filesystem for a read-only open. The caller
   * keeps its lookup references alive until acquisition settles, then forgets it.
   * path supplies diagnostics; root and noFollow must be applied when resolving. */
  readonly resolved?: ResolvedFusePath;
  readonly access?: "read" | "write" | "readwrite";
  readonly root?: FuseInode;
  readonly noFollow?: boolean;
  /** Transfer cleanup authority for an exclusively created file. */
  readonly ownCleanup?: boolean;
  /** Collect acquisition cleanup failures without replacing the primary error. */
  readonly cleanupFailures?: unknown[];
}

type OpenedFuseFile = FuseCreatedEntry & Pick<ResolvedFusePath, "canonicalPath" | "ancestors"> & { release(options?: FuseReleaseOptions): Promise<void> };
export async function openFuseFile(fs: FuseFileSystem, path: FusePath, options: OpenFuseFileOptions, write: ChildWrite): Promise<OpenedFuseFile | undefined>;
export async function openFuseFile(fs: FuseFileSystem, path: FusePath, options: OpenFuseFileOptions): Promise<OpenedFuseFile>;
export async function openFuseFile(fs: FuseFileSystem, path: FusePath,
  options: OpenFuseFileOptions, write?: ChildWrite): Promise<OpenedFuseFile | undefined> {
  const { signal, pathLimits, mode, flag, writeOperation, synchronization, access = flag === "r" ? "read" : "write", noFollow, ownCleanup, cleanupFailures, resolved: borrowed } = options;
  const root = Object.prototype.hasOwnProperty.call(options, "root") ? options.root : undefined;
  const ioFlags = options.ioFlags?.size ? new Set(options.ioFlags) : undefined;
  signal?.throwIfAborted();
  if (ioFlags && !fs.setIoFlags) throw new FsError("ENOTSUP");
  if (mode !== undefined && (!Number.isSafeInteger(mode) || mode < 0 || mode > 0o7777)) throw new FsError("EINVAL");
  if (!["r", "w", "wx", "a", "ax"].includes(flag) || !["read", "write", "readwrite"].includes(access)
    || flag === "w" && access === "read") throw new FsError("EINVAL");
  if (borrowed && (flag !== "r" || access !== "read" || root !== undefined || noFollow !== undefined || write !== undefined)) throw new FsError("EINVAL");
  if (flag !== "r" && !fs.create || flag === "w" && !fs.setattr) throw new FsError("ENOTSUP");
  if (writeOperation !== undefined) {
    if (writeOperation !== "write" && writeOperation !== "append") throw new FsError("EINVAL");
    if (!fs[writeOperation]) throw new FsError("ENOTSUP");
  }
  if (synchronization !== undefined) {
    if (synchronization !== "data" && synchronization !== "all") throw new FsError("EINVAL");
    if (!fs.fsync) throw new FsError("ENOTSUP");
  }
  const bytes = pathBytes(path);
  if (!bytes.length) fail("ENOENT", "open");
  if (bytes.includes(0)) fail("EINVAL", "open");
  const exclusive = flag === "wx" || flag === "ax";
  if (ownCleanup && !exclusive) throw new FsError("EINVAL");
  let created: FuseCreatedEntry | undefined;
  let resolved: ResolvedFusePath | undefined;
  let openedIno: FuseInode | undefined;
  let unclaimedIno: FuseInode | undefined;
  let fh: FuseFileHandle | undefined;
  let releasing: Promise<void> | undefined;
  let discard = false;
  const release = (options?: FuseReleaseOptions) => {
    if (releasing) return releasing;
    discard ||= options?.discard === true;
    return releasing = (async () => {
    const results = await Promise.allSettled([
      ...(fh === undefined ? [] : [Promise.resolve().then(() => fs.release(openedIno!, fh!, discard ? { discard: true } : undefined))]),
      ...(unclaimedIno === undefined ? [] : [Promise.resolve().then(() => fs.forget(unclaimedIno!, 1))]),
      ...(resolved === undefined || borrowed !== undefined ? [] : [Promise.resolve().then(() => resolved!.forget())]),
    ]);
    const failures = results.filter(result => result.status === "rejected").map(result => result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "file cleanup failed");
    })();
  };
  try {
    const resolution = { ...(signal === undefined ? {} : { signal }),
      ...(root === undefined ? {} : { root }), ...(pathLimits === undefined ? {} : { pathLimits }), followFinal: !exclusive && !noFollow };
    const create = flag === "r" || ioFlags?.has("directory") ? undefined : async (parent: FuseInode, name: Uint8Array) => {
      const create = fs.create!;
      signal?.throwIfAborted();
      const receipt = await create.call(fs, parent, name, { flag: ioFlags && flag === "w" ? "a" : flag, access, ...(writeOperation === undefined ? {} : { writeOperation }), ...(synchronization === undefined ? {} : { synchronization }), ...(mode === undefined ? {} : { mode }), ...(signal === undefined ? {} : { signal }), ...(ownCleanup ? { ownCleanup: true } : {}) });
      openedIno = receipt.ino;
      unclaimedIno = openedIno;
      fh = receipt.fh;
      const { attr, creation, boundary, cleanup } = receipt;
      created = { ino: openedIno, fh, attr, creation,
        ...(boundary === undefined ? {} : { boundary }), ...(cleanup === undefined ? {} : { cleanup }) };
      if (ioFlags) {
        await fs.setIoFlags!(openedIno, fh, ioFlags, options);
        signal?.throwIfAborted();
        if (flag === "w" && created.attr.type === "file") {
          created = { ...created, attr: await fs.setattr!(openedIno, { size: 0n }, fh, options),
            creation: created.creation === "created" ? "created" : "truncated" };
        }
      }
      unclaimedIno = undefined;
      return created;
    };
    resolved = borrowed ?? (write ? await walkFusePath(fs, bytes, resolution, create, write) : await walkFusePath(fs, bytes, resolution, create));
    if (!resolved) return;
    if (created) return { ...created, canonicalPath: resolved.canonicalPath, ancestors: resolved.ancestors, release };
    if (exclusive) throw new FsError("EEXIST");
    if (resolved.attr.type === "symlink") throw new FsError("ELOOP");
    const open = fs.open;
    signal?.throwIfAborted();
    openedIno = resolved.ino;
    fh = await open.call(fs, resolved.ino, { access, ...(writeOperation === undefined ? {} : { writeOperation }), ...(synchronization === undefined ? {} : { synchronization }), ...(resolved.attr.type === "character" ? { special: "character" } : {}), ...(signal === undefined ? {} : { signal }) });
    if (ioFlags) await fs.setIoFlags!(openedIno, fh, ioFlags, options);
    const metadataOptions = { ...(signal === undefined ? {} : { signal }), ...(pathLimits === undefined ? {} : { pathLimits }),
      ...(options.removal === undefined ? {} : { removal: options.removal }), [budgetKey]: Reflect.get(options, budgetKey) };
    let attr: FuseStat;
    if (flag === "w" && resolved.attr.type === "file") {
      const setattr = fs.setattr!;
      const fileInfo = fs.fileInfo;
      let conditional = false;
      if (fileInfo) {
        try { conditional = (await fileInfo.call(fs, resolved.ino, fh, options)).publication === "conditional"; }
        catch (error) { if (!isFsError(error, "ENOTSUP")) throw error; }
      }
      const flush = conditional ? fs.flush : undefined;
      if (conditional && !flush) throw new FsError("ENOTSUP");
      signal?.throwIfAborted();
      attr = await setattr.call(fs, resolved.ino, { size: 0n }, fh, options);
      if (flush && writeOperation !== "write") {
        signal?.throwIfAborted();
        await flush.call(fs, resolved.ino, fh, options);
        attr = await fs.getattr(resolved.ino, fh, metadataOptions);
      }
    } else {
      const getattr = fs.getattr;
      signal?.throwIfAborted();
      attr = await getattr.call(fs, resolved.ino, fh, metadataOptions);
    }
    signal?.throwIfAborted();
    return { ...resolved, attr, fh, creation: flag === "w" && attr.type === "file" ? "truncated" : "opened", release };
  } catch (error) {
    discard = true;
    try { await created?.cleanup?.remove(); } catch (reason) { cleanupFailures?.push(reason); }
    try { await release(); } catch (reason) { cleanupFailures?.push(reason); }
    signal?.throwIfAborted();
    if (typeof path === "string" && isFsError(error) && error.path === undefined) {
      const annotated = toFsError(error, { path });
      annotated.message = `${error.message} '${path}'`;
      throw annotated;
    }
    throw error;
  }
}

/** Whole-file writes may expose settled prefixes, just like POSIX writeFile.
 * Conditional atomic replacement uses publish(), never this convenience API. */
export async function writeFuseFile(fs: FuseFileSystem, path: FusePath, input: Uint8Array | ByteSource,
  options: Omit<OpenFuseFileOptions, "flag" | "writeOperation" | "synchronization" | "ownCleanup" | "ioFlags"> & { readonly flag?: OpenFuseFileOptions["flag"]; readonly flush?: boolean } = {}): Promise<void> {
  const buffer = input instanceof Uint8Array && input.byteLength <= 4 * 1024 * 1024 ? new Uint8Array(input) : undefined;
  const source = buffer ? undefined : input instanceof Uint8Array ? toByteSource(input) : input;
  if (!buffer && (source === null || typeof source !== "object" || typeof source[Symbol.asyncIterator] !== "function")) throw new FsError("EINVAL");
  const controls = { ...options, ...(options.signal === undefined ? {} : { signal: options.signal }) };
  if (controls.flush !== undefined && typeof controls.flush !== "boolean") throw new FsError("EINVAL");
  const append = controls.flag === "a" || controls.flag === "ax";
  const buffered = buffer && (controls.flag === undefined || controls.flag === "w") && (controls.access === undefined || controls.access === "write")
    && controls.flush !== true && controls.root === undefined ? { bytes: buffer, ...(controls.mode === undefined ? {} : { mode: controls.mode }) } : undefined;
  const opening: OpenFuseFileOptions = { ...controls, ...(controls.flush ? { synchronization: "all" as const } : {}), flag: controls.flag ?? "w", writeOperation: append ? "append" : "write" };
  const file = buffered ? await openFuseFile(fs, path, opening, buffered) : await openFuseFile(fs, path, opening);
  if (!file) return;
  const content = source ?? toByteSource(buffer!);
  let failed = false;
  let offset = 0n;
  try {
    const chunkSize = preferredChunkSize(file.attr);
    const iterator = file.attr.type === "character" ? content[Symbol.asyncIterator]() : undefined;
    let sourceFailed = false;
    let pulls = 0, pendingBytes = 0;
    try {
    // Character-device streams own producer return even after EOF or abort.
    // Ordinary files retain standard iterator exhaustion semantics.
    const chunks = iterator ? { [Symbol.asyncIterator]: () => ({ next: iterator.next.bind(iterator) }) } : content;
    for await (const bytes of readBytes(chunks, controls.signal)) {
      if (iterator) {
        pendingBytes += bytes.length;
        if (++pulls >= 64 || pendingBytes >= 65536) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          controls.signal?.throwIfAborted();
          pulls = pendingBytes = 0;
        }
      }
      for (let position = 0; position < bytes.length;) {
      controls.signal?.throwIfAborted();
      const chunk = bytes.slice(position, Math.min(bytes.length, position + chunkSize));
      let count: number;
      if (append) {
        const append = fs.append!;
        controls.signal?.throwIfAborted();
        count = (await append.call(fs, file.ino, file.fh, chunk, controls)).count;
      } else {
        const write = fs.write!;
        controls.signal?.throwIfAborted();
        count = await write.call(fs, file.ino, file.fh, offset, chunk, controls);
      }
      if (!Number.isSafeInteger(count) || count <= 0 || count > chunk.length) throw new FsError("EIO");
      offset += BigInt(count);
      position += count;
      }
    }
    } catch (error) { sourceFailed = true; throw error; }
    finally {
      await finishCleanup(async () => {
        try { await iterator?.return?.(); }
        catch (error) { controls.signal?.throwIfAborted(); throw error; }
        controls.signal?.throwIfAborted();
      }, sourceFailed);
    }
    const flush = fs.flush;
    controls.signal?.throwIfAborted();
    if (flush) await flush.call(fs, file.ino, file.fh, controls);
    if (controls.flush) {
      controls.signal?.throwIfAborted();
      await fs.fsync!(file.ino, file.fh, false, controls);
    }
  } catch (error) {
    failed = true;
    const binding = file.ancestors.at(-1);
    if (offset === 0n && error instanceof Error && Object.getOwnPropertyDescriptor(error, "code")?.value === "ENOSPC"
      && file.creation === "created" && file.attr.revision !== undefined && binding && fs.unlink) {
      // A refused first write owns only this still-empty creation. A concurrent
      // write or replacement invalidates the receipt and must survive cleanup.
      await finishCleanup(() => fs.unlink!(binding.parent, binding.name, { expected: file.attr.revision! }).then(() => {}), true);
    }
    throw error;
  }
  finally { await finishCleanup(() => file.release(failed ? { discard: true } : undefined), failed); }
}

function nonnegative(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }

function preferredChunkSize(attr: FuseStat): number {
  // Preserve the default for local block-size hints and bound remote hints.
  const hint = attr.type === "file" ? attr.preferredIoBlockSize : undefined;
  return typeof hint === "bigint" && hint > 65536n
    ? Number(hint < 8388608n ? hint : 8388608n) : 65536;
}

function readChunks(fs: FuseFileSystem, path: FusePath, options: ReadStreamOptions & Pick<OpenFuseFileOptions, "access" | "root" | "noFollow">, maxBytes: number, wholeFile: boolean): AsyncGenerator<Uint8Array> {
  const stopping = wholeFile ? undefined : new AbortController();
  let signal = options.signal;
  let signals: AbortSignalScope | undefined;
  let cleanup: Promise<void> | undefined;
  let finished = false;
  const generator = (async function* (): AsyncGenerator<Uint8Array> {
    let resolved: ResolvedFusePath | undefined;
    let fh: FuseFileHandle | undefined;
    let ranged = false;
    let failed = false;
    try {
      if (stopping) {
        if (signal === undefined) signal = stopping.signal;
        else if (typeof AbortSignal.any === "function") signal = AbortSignal.any([signal, stopping.signal]);
        else {
          signals = composeAbortSignals([signal, stopping.signal]);
          signal = signals.signal;
        }
      }
      const controls = signal === undefined ? {} : { signal };
      signal?.throwIfAborted();
      const start = options.start ?? 0;
      const end = options.endExclusive ?? Number.MAX_SAFE_INTEGER;
      let chunkSize = options.chunkSize ?? 65536;
      if (!nonnegative(start) || !nonnegative(end) || end < start || !nonnegative(chunkSize) || chunkSize === 0) fail("EINVAL", "readStream");
      const root = Object.prototype.hasOwnProperty.call(options, "root") ? options.root : undefined;
      const resolution = { ...controls, ...(root === undefined ? {} : { root }), ...(options.pathLimits === undefined ? {} : { pathLimits: options.pathLimits }), followFinal: !options.noFollow };
      if ((wholeFile || (start === 0 && options.endExclusive === undefined)) && (options.access ?? "read") === "read") {
        // A bounded child read avoids a leaf handle for small files. Overflow
        // resumes ordinary streaming in the same path walk.
        const read: ChildRead = wholeFile ? { maxBytes } : { maxBytes: Math.min(maxBytes, chunkSize, 65536), stream: true };
        try { resolved = await walkFusePath(fs, path, resolution, read); }
        catch (error) {
          if (isFsError(error)) signal?.throwIfAborted();
          if (typeof path === "string" && isFsError(error) && error.path === undefined) {
            const annotated = toFsError(error, { path });
            annotated.message = `${error.message} '${path}'`;
            throw annotated;
          }
          throw error;
        }
        if (!resolved) {
          if (wholeFile) yield read.bytes!;
          else if (byteLength.call(read.bytes!)) yield new Uint8Array(read.bytes!);
          return;
        }
      } else resolved = await resolveFusePath(fs, path, resolution);
      signal?.throwIfAborted();
      if (resolved.attr.type === "symlink") throw new FsError("ELOOP");
      if (wholeFile && resolved.attr.type === "file" && (options.access ?? "read") === "read") {
        const readAll = fs.readAll;
        signal?.throwIfAborted();
        if (readAll) {
          let bytes!: Uint8Array;
          let unsupported = false;
          try { bytes = await readAll.call(fs, resolved.ino, maxBytes, controls); }
          catch (error) {
            signal?.throwIfAborted();
            if (!isFsError(error, "ENOTSUP")) throw error;
            unsupported = true;
          }
          signal?.throwIfAborted();
          if (!unsupported) {
            if (arrayType.call(bytes) !== "Uint8Array") fail("EIO", "readFile");
            if (byteLength.call(bytes) > maxBytes) fail("EFBIG", "readFile", path);
            yield bytes;
            return;
          }
        }
      }
      if (!wholeFile && resolved.attr.type === "file") {
        const openReadRange = fs.openReadRange;
        signal?.throwIfAborted();
        if (openReadRange) {
          try {
            fh = await openReadRange.call(fs, resolved.ino, BigInt(start), options.endExclusive === undefined ? undefined : BigInt(end), controls);
            ranged = true;
          } catch (error) {
            if (!isFsError(error, "ENOTSUP")) throw error;
            signal?.throwIfAborted();
          }
        }
      }
      if (fh === undefined && resolved.attr.type === "file" && (options.access ?? "read") === "read") {
        const openSnapshot = fs.openSnapshot;
        signal?.throwIfAborted();
        if (openSnapshot) {
          try { fh = await openSnapshot.call(fs, resolved.ino, controls); }
          catch (error) {
            if (!isFsError(error, "ENOTSUP")) throw error;
            signal?.throwIfAborted();
          }
        }
      }
      if (fh === undefined) {
        const open = fs.open;
        signal?.throwIfAborted();
        fh = await open.call(fs, resolved.ino, { access: options.access ?? "read", ...(resolved.attr.type === "character" ? { special: "character" } : {}), ...(signal === undefined ? {} : { signal }) });
      }
      signal?.throwIfAborted();
      const getattr = fs.getattr;
      signal?.throwIfAborted();
      const attr = await getattr.call(fs, resolved.ino, fh, controls);
      signal?.throwIfAborted();
      let info;
      try {
        const fileInfo = fs.fileInfo;
        signal?.throwIfAborted();
        info = await fileInfo?.call(fs, resolved.ino, fh, controls);
      }
      catch (error) {
        signal?.throwIfAborted();
        if (!isFsError(error, "ENOTSUP")) throw error;
      }
      signal?.throwIfAborted();
      if (options.chunkSize === undefined && info?.seekable === true) chunkSize = preferredChunkSize(attr);
      const skipPrefix = !ranged && info?.seekable !== true && attr.type === "file" && info?.wholeFile === true;
      if (start && !ranged && info?.seekable !== true && !skipPrefix) throw new FsError("ESPIPE", { syscall: "readStream" });
      if ((info?.seekable === true || wholeFile && info?.wholeFile === true) && maxBytes !== Infinity) {
        const size = wholeFile ? attr.size : attr.size <= BigInt(start) ? 0n : (attr.size < BigInt(end) ? attr.size : BigInt(end)) - BigInt(start);
        if (size > BigInt(maxBytes)) fail("EFBIG", "readFile", path);
      }
      const needsStreamBound = wholeFile && maxBytes === Infinity && (info?.seekable !== true && info?.wholeFile !== true || attr.type !== "file");
      let position = skipPrefix ? 0n : BigInt(start), total = 0;
      while (start < end && position < BigInt(end)) {
        signal?.throwIfAborted();
        const skipping = position < BigInt(start);
        const maximum = Math.min(needsStreamBound ? 1 : chunkSize, Number(BigInt(skipping ? start : end) - position), skipping || maxBytes === Infinity ? Infinity : maxBytes - total + 1);
        const read = fs.read;
        signal?.throwIfAborted();
        const chunk = await read.call(fs, resolved.ino, fh, position, maximum, controls);
        signal?.throwIfAborted();
        if (arrayType.call(chunk) !== "Uint8Array") fail("EIO", "read");
        const length = byteLength.call(chunk) as number;
        if (length > maximum) fail("EIO", "read");
        if (!length) break;
        if (skipping) { position += BigInt(length); continue; }
        if (needsStreamBound) throw new FsError("EFBIG", { syscall: "readFile", ...(typeof path === "string" ? { path } : {}),
          message: "whole-stream input requires a finite maxBytes; use readFuseFileStream for streaming input" });
        if (length > maxBytes - total) fail("EFBIG", "readFile", path);
        total += length;
        position += BigInt(length);
        yield wholeFile ? chunk : new Uint8Array(chunk);
      }
    } catch (error) {
      if (stopping?.signal.aborted && signal?.reason === stopping.signal.reason && error === signal?.reason) return;
      failed = true;
      throw error;
    } finally {
      try {
        if (resolved) {
          const entry = resolved;
          cleanup = (async () => {
            let releaseFailed = false;
            try { if (fh !== undefined) await fs.release(entry.ino, fh); }
            catch (error) { releaseFailed = true; throw error; }
            finally { await finishCleanup(entry.forget, releaseFailed); }
          })();
          await finishCleanup(() => cleanup!, failed);
        }
      } finally { finished = true; signals?.dispose(); }
    }
  })();
  if (stopping) {
    const stream = Object.assign(generator, { abortSignal: options.signal });
    const originalReturn = stream.return.bind(stream);
    stream.return = async value => {
      const active = !finished;
      stopping.abort();
      const result = await originalReturn(value);
      if (active) await cleanup;
      return result;
    };
    return stream;
  }
  return generator;
}

/** Bounded positioned reads; early iterator return releases handles and lookups. */
export function readFuseFileStream(fs: FuseFileSystem, path: FusePath, options: ReadStreamOptions & Pick<ReadFileOptions, "maxBytes"> & Pick<OpenFuseFileOptions, "root" | "noFollow"> = {}): AsyncGenerator<Uint8Array> {
  const maximum = options.maxBytes ?? Infinity;
  if (maximum !== Infinity && !nonnegative(maximum)) fail("EINVAL", "readFile");
  return readChunks(fs, path, { ...options }, maximum, false);
}

export async function readFuseFile(fs: FuseFileSystem, path: FusePath, options: ReadFileOptions & Pick<OpenFuseFileOptions, "access" | "root" | "noFollow"> = {}): Promise<Uint8Array> {
  const signal = options.signal;
  signal?.throwIfAborted();
  const { noFollow, pathLimits } = options;
  const root = Object.prototype.hasOwnProperty.call(options, "root") ? options.root : undefined;
  const controls = { ...(signal === undefined ? {} : { signal }), ...(options.access === undefined ? {} : { access: options.access }), ...(root === undefined ? {} : { root }), ...(noFollow === undefined ? {} : { noFollow }), ...(pathLimits === undefined ? {} : { pathLimits }) };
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


async function* directoryEntries(fs: FuseFileSystem, path: FusePath, options: ReadDirectoryOptions & ResolveFusePathOptions & { readonly maxBytes?: number }, complete = false): AsyncGenerator<FuseDirectoryEntry> {
  const { signal } = options;
  const controls = signal === undefined ? {} : { signal };
  signal?.throwIfAborted();
  const limit = options.maxEntries ?? Infinity;
  const byteLimit = options.maxBytes ?? Infinity;
  if (byteLimit !== Infinity && !nonnegative(byteLimit)) fail("EINVAL", "readdir");
  if (limit !== Infinity && !nonnegative(limit)) fail("EINVAL", "readdir");
  const directory: ChildDirectory = { maxEntries: limit };
  let resolved: ResolvedFusePath | undefined;
  try { resolved = complete ? await walkFusePath(fs, path, options, directory) : await resolveFusePath(fs, path, options); }
  catch (error) {
    if (isFsError(error)) signal?.throwIfAborted();
    if (typeof path === "string" && isFsError(error) && error.path === undefined) {
      const annotated = toFsError(error, { path });
      annotated.message = `${error.message} '${path}'`;
      throw annotated;
    }
    throw error;
  }
  let dh: FuseDirectoryHandle | undefined;
  let failed = false;
  try {
    signal?.throwIfAborted();
    if (resolved) {
      const opendir = fs.opendir;
      signal?.throwIfAborted();
      dh = await opendir.call(fs, resolved.ino, controls);
    }
    signal?.throwIfAborted();
    let offset = 0n, count = 0, bytes = 0;
    // Brent's cycle detector retains one cookie, independent of directory size.
    let anchor = 0n, distance = 0n, power = 1n;
    // Early exits read one small page; long listings grow toward 1000 so
    // remote directories cost a few round trips, not one per 128 entries.
    for (let pageSize = 128; ; pageSize = Math.min(pageSize * 2, 1000)) {
      const maximum = Math.min(pageSize, limit === Infinity ? Infinity : limit - count + 1);
      signal?.throwIfAborted();
      let page;
      if (resolved) {
        const readdir = fs.readdir;
        signal?.throwIfAborted();
        page = await readdir.call(fs, resolved.ino, dh!, offset, maximum, controls);
      } else page = { entries: directory.entries!, eof: true };
      signal?.throwIfAborted();
      const entries = page?.entries;
      if (!Array.isArray(entries)) fail("EIO", "readdir");
      const pageLength = entries.length;
      const eof = page.eof;
      if (typeof eof !== "boolean" || pageLength > maximum || pageLength === 0 && !eof
        || entries.length !== pageLength) fail("EIO", "readdir");
      for (let index = 0; index < pageLength; index++) {
        if (entries.length !== pageLength) fail("EIO", "readdir");
        const entry = entries[index];
        signal?.throwIfAborted();
        if (entry === null || typeof entry !== "object") fail("EIO", "readdir");
        const { name, type, nextOffset } = entry;
        if (entries.length !== pageLength) fail("EIO", "readdir");
        if (arrayType.call(name) !== "Uint8Array") fail("EIO", "readdir");
        const length = byteLength.call(name) as number;
        if (!length || Uint8Array.prototype.includes.call(name, 0) || Uint8Array.prototype.includes.call(name, 47)
          || name[0] === 46 && (length === 1 || length === 2 && name[1] === 46)
          || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(type)
          || typeof nextOffset !== "bigint" || nextOffset <= 0n || nextOffset > 0xffffffffffffffffn
          || nextOffset === offset) fail("EIO", "readdir");
        if (count === limit || length > byteLimit - bytes) fail("EFBIG", "readdir");
        bytes += length;
        if (nextOffset === anchor) fail("EIO", "readdir");
        if (++distance === power) {
          anchor = nextOffset; distance = 0n;
          if (power < 0x10000000000000000n) power *= 2n;
        }
        count++;
        offset = nextOffset;
        yield { name: new Uint8Array(name), type, nextOffset };
      }
      if (entries.length !== pageLength) fail("EIO", "readdir");
      if (eof) return;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const abortedBeforeCleanup = signal?.aborted;
    await finishCleanup(async () => {
      let releaseFailed = false;
      try { if (dh !== undefined) await fs.releasedir(resolved!.ino, dh); }
      catch (error) { releaseFailed = true; throw error; }
      finally { if (resolved) await finishCleanup(resolved.forget, releaseFailed); }
    }, failed);
    // Preserve completed iteration, but surface cancellation that starts during cleanup.
    if (!failed && !abortedBeforeCleanup) signal?.throwIfAborted();
  }
}

/** Lazy bounded pages. The optional entry cap applies to the whole enumeration. */
export function iterateFuseDirectory(fs: FuseFileSystem, path: FusePath, options: ReadDirectoryOptions & ResolveFusePathOptions & { readonly maxBytes?: number } = {}): AsyncGenerator<FuseDirectoryEntry> {
  return directoryEntries(fs, path, { ...options });
}

/** Collect one native directory, refusing explicit cap overflow before growth. */
export async function readFuseDirectory(fs: FuseFileSystem, path: FusePath, options: ReadDirectoryOptions & ResolveFusePathOptions = {}): Promise<FuseDirectoryEntry[]> {
  const entries: FuseDirectoryEntry[] = [];
  for await (const entry of directoryEntries(fs, path, { ...options }, true)) entries.push(entry);
  return entries;
}
