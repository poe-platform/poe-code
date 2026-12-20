import { finishCleanup } from "../../contracts/cleanup.js";
import { fuseGetattrBacking, registerFuseIdentity, resolveFuseIdentity, type FuseIdentityOptions } from "../fuse-identity.js";
import type { FuseBatchFile, FuseDirectoryEntry, FuseDirectoryHandle, FuseEntry, FuseFileHandle, FuseFileSystem, FuseGetattrOptions, FuseInode, FuseMutationOptions, FuseOpenOptions, FusePublicationOptions, FusePublishedEntry, FuseRemovalReceipt, FuseRevision, FuseStat, FuseTreeCleanup, ResolvedFusePath } from "../../contracts/fuse.js";
import type { ByteSource } from "../../contracts/io.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import { FsError, isFsError } from "../../contracts/errors.js";
import { isPathWithin, normalizePath, dirname } from "../../contracts/virtual-path.js";
import { scopeFuseFileSystem } from "../fuse-scoped.js";
import { removeFuseEntry } from "../fuse-path-mutations.js";
import { resolveFusePath, resolveOwningLayerOperand } from "../fuse-runtime.js";
import { fuseAtomicInspections, fuseCommitGuard, fuseQuotaCensus, fuseQuotaCensuses, registerFuseCensus } from "../fuse-atomic.js";
import { copyFuseStat } from "../fuse-stat.js";
import { budgetKey } from "../../platform/transport-budget.js";
import { appendRelocation, movedPath, type PathRelocation } from "./path-relocation.js";

interface Side { core: FuseFileSystem; ino: FuseInode; copy?: FusePublishedEntry; identity?: Awaited<ReturnType<typeof resolveFuseIdentity>> }
interface LowerChange { entry: Node; version: bigint; ctimeNs: bigint }
interface WhiteoutBranch { children: Map<string, WhiteoutBranch>; path?: string }
interface Node {
  ino: FuseInode;
  parent?: Node;
  name: Uint8Array;
  path: string;
  upper?: Side;
  lower?: Side;
  references: number;
  // Includes replaced and anonymous children retained by lookups or handles.
  dependents: Set<Node>;
  handles: number;
  children: Map<string, Node>;
  visibility?: { generation: number; children: boolean };
  boundary?: Node;
  removedDirectory?: boolean;
  directoryTimes?: { backingMtimeNs: bigint | undefined; mtimeNs: bigint; ctimeNs: bigint };
}
interface File { node: Node; side: Side; fh: FuseFileHandle }
interface DirectoryCursor { ordinal: bigint; phase: 0 | 1 | 2; offset: bigint; anchor: bigint; distance: bigint; window: bigint }
interface Directory { node: Node; upper?: { side: Side; dh: FuseDirectoryHandle }; lower?: { side: Side; dh: FuseDirectoryHandle }; cursor: DirectoryCursor; checkpoints: Map<bigint, DirectoryCursor>; highWater: bigint; generation: number }
interface LinkOrigin { source: ResolvedFusePath; target: string; canonical: string; moves: PathRelocation[] }
interface Revision { side: Side; revision: FuseRevision; generation?: number; lowerChange?: LowerChange; nlink: bigint | undefined }

export interface OverlayFuseFileSystemOptions {
  readonly upper: FuseFileSystem;
  readonly lower: FuseFileSystem;
  readonly maxBufferBytes?: number;
}

/** Copy-on-write authority and whiteouts belong to this retained inode view. */
export function createOverlayFuseFileSystem(options: OverlayFuseFileSystemOptions): FuseFileSystem {
  const { upper, lower, maxBufferBytes = Infinity } = options;
  if (upper === lower) throw new TypeError("Overlay upper and lower must be distinct backends");
  if (maxBufferBytes !== Infinity && (!Number.isSafeInteger(maxBufferBytes) || maxBufferBytes < 0)) throw new RangeError("Invalid overlay buffer limit");
  const whiteouts = new Set<string>(), opaque = new Set<string>();
  const whiteoutRoot: WhiteoutBranch = { children: new Map() };
  let whiteoutBytes = 0;
  let queue = Promise.resolve();
  let mutating = false;
  const mutate = async <T>(controls: FsOptions, operation: () => Promise<T>): Promise<T> => {
    controls.signal?.throwIfAborted();
    const previous = queue;
    let release!: () => void;
    queue = new Promise<void>(resolve => { release = resolve; });
    try {
      if (!controls.signal) await previous;
      else await new Promise<void>((resolve, reject) => {
        const signal = controls.signal!;
        const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
        signal.addEventListener("abort", abort, { once: true });
        void previous.then(() => { signal.removeEventListener("abort", abort); resolve(); });
      });
    } catch (error) { void previous.then(release); throw error; }
    try { controls.signal?.throwIfAborted(); mutating = true; return await operation(); }
    finally { mutating = false; release(); }
  };
  const nodes = new Map<FuseInode, Node>(), files = new Map<FuseFileHandle, File>(), directories = new Map<FuseDirectoryHandle, Directory>();
  const revisions = new WeakMap<FuseRevision, Revision>();
  const changedDirectories = new Set<Node>();
  const lowerChanges = new Map<object, Map<object | string, LowerChange>>();
  // Copies retain their original scope and link proof until removal or replacement.
  const copiedBoundaries = new Set<Node>(), linkOrigins = new Map<Node, LinkOrigin>();
  const revisionCache = new Map([upper, lower].map(layer => [layer, new WeakMap<FuseRevision, FuseRevision>()]));
  const cleanups = new WeakMap<FuseTreeCleanup, Node>();
  let generation = 0, visibilityGeneration = 0;
  let cleanupFailure: unknown;
  const cleanupAfterFailure = async (operation: () => Promise<void>): Promise<void> => {
    try { await operation(); } catch (error) { cleanupFailure ??= error; }
  };
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const root: Node = { ino: {} as FuseInode, name: new Uint8Array(), path: "/", upper: { core: upper, ino: upper.root }, lower: { core: lower, ino: lower.root }, references: 0, dependents: new Set(), handles: 0, children: new Map() };
  nodes.set(root.ino, root);
  const fail = (code: ConstructorParameters<typeof FsError>[0]): never => { throw new FsError(code); };
  const node = (ino: FuseInode): Node => nodes.get(ino) ?? fail("EBADF");
  const selected = (entry: Node): Side => entry.upper ?? entry.lower ?? fail("EBADF");
  const admitSynchronization = async (entry: Node, writable: boolean, options: FsOptions & Pick<FuseOpenOptions, "synchronization">): Promise<void> => {
    if (options.synchronization === undefined) return;
    if (options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
    // Missing upper entries inherit the destination of their nearest retained
    // upper directory. Check it before ensureUpper creates any ancestor or file.
    let destination = entry;
    if (writable) while (!destination.upper && destination.parent) destination = destination.parent;
    const side = writable ? destination.upper! : selected(entry);
    if (!side.core.fsync) fail("ENOTSUP");
    await side.core.access(side.ino, writable ? 2 : 0, options);
  };
  const component = (input: Uint8Array): { bytes: Uint8Array; name: string } => {
    if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)) fail("EINVAL");
    const bytes = new Uint8Array(input);
    let name: string;
    try { name = decoder.decode(bytes); } catch { return fail("ENOTSUP"); }
    if (name === "." || name === "..") fail("EINVAL");
    if (bytes.length > 255) fail("ENAMETOOLONG");
    return { bytes, name };
  };
  const childPath = (parent: Node, name: string): string => `${parent.path === "/" ? "" : parent.path}/${name}`;
  const lowerVisible = (path: string, includeSelf = true): boolean => {
    let end = path.length;
    for (;;) {
      const prefix = path.slice(0, end) || "/";
      if ((includeSelf || end !== path.length) && whiteouts.has(prefix) || end !== path.length && opaque.has(prefix)) return false;
      if (prefix === "/") return true;
      end = path.lastIndexOf("/", end - 1);
    }
  };
  const lowerChildrenVisible = (entry: Node): boolean => {
    // Copy-up changes backing entries but preserves lower visibility. Share
    // ancestry until a namespace mutation can change paths or hiding markers.
    // Rebuild iteratively, including for detached directory handles.
    const pending: Node[] = [];
    let ancestor: Node | undefined = entry;
    while (ancestor && ancestor.visibility?.generation !== visibilityGeneration) {
      pending.push(ancestor); ancestor = ancestor.parent;
    }
    let visible = ancestor?.visibility?.children ?? true;
    for (let index = pending.length - 1; index >= 0; index--) {
      const current = pending[index]!;
      visible = visible && !current.removedDirectory && !whiteouts.has(current.path) && !opaque.has(current.path);
      current.visibility = { generation: visibilityGeneration, children: visible };
    }
    return visible;
  };
  const whiteoutSize = (path: string): number =>
    24 + 23 * (path.split("/").length - 1) + new TextEncoder().encode(path).length;
  const needsWhiteout = (parent: Node | undefined, name: Uint8Array, path: string, guards: Array<() => void>): boolean => {
    if (!parent?.lower || !lowerVisible(path, false)) return false;
    const inspection = fuseAtomicInspections.get(lower), lowerParent = parent.lower.ino;
    // An external lower layer cannot prove absence at the upper commit. Keep
    // its tombstone; only an atomic observation can safely omit that marker.
    if (!inspection || !fuseAtomicInspections.has(upper) || inspection.lookup(lowerParent, name)) return true;
    guards.push(() => { if (inspection.lookup(lowerParent, name)) fail("EAGAIN"); });
    return false;
  };
  const prepareWhiteouts = (paths: readonly string[], removed: readonly string[], directory = false): (() => void) => {
    const additions = new Map<string, number>(), covered = new Map<string, number>();
    let bytes = whiteoutBytes;
    for (const path of removed) {
      if (whiteouts.has(path) && !paths.includes(path)) {
        const size = whiteoutSize(path);
        covered.set(path, size); bytes -= size;
      }
      if (!directory) continue;
      // Follow components to the removed subtree, never unrelated markers.
      let branch: WhiteoutBranch | undefined = whiteoutRoot;
      for (const name of path.slice(1).split("/")) branch = branch?.children.get(name);
      const pending = branch ? [...branch.children.values()] : [];
      while (pending.length) {
        const hidden = pending.pop()!;
        if (hidden.path !== undefined && !covered.has(hidden.path)) {
          const size = whiteoutSize(hidden.path);
          covered.set(hidden.path, size); bytes -= size;
        }
        for (const child of hidden.children.values()) pending.push(child);
      }
    }
    for (const path of paths) {
      if (!lowerVisible(path) || additions.has(path)) continue;
      // Logical metadata bound: 24 bytes per path and component, plus UTF-8 bytes.
      const size = whiteoutSize(path);
      bytes += size;
      if (bytes > 16 * 1024 * 1024) return fail("ENOSPC");
      additions.set(path, size);
    }
    // Namespace mutations are serialized; replace covered markers only after
    // backing success, so a failed removal leaves both visibility and budget intact.
    return () => {
      for (const [path, size] of covered) {
        const ancestors: Array<{ branch: WhiteoutBranch; name: string }> = [];
        let branch = whiteoutRoot;
        for (const name of path.slice(1).split("/")) {
          ancestors.push({ branch, name });
          branch = branch.children.get(name)!;
        }
        delete branch.path;
        for (let index = ancestors.length - 1; index >= 0 && !branch.path && !branch.children.size; index--) {
          const ancestor = ancestors[index]!;
          ancestor.branch.children.delete(ancestor.name); branch = ancestor.branch;
        }
        whiteouts.delete(path); opaque.delete(path); whiteoutBytes -= size;
      }
      for (const [path, size] of additions) {
        let branch = whiteoutRoot;
        for (const name of path.slice(1).split("/")) {
          let child = branch.children.get(name);
          if (!child) { child = { children: new Map() }; branch.children.set(name, child); }
          branch = child;
        }
        branch.path = path;
        whiteouts.add(path); whiteoutBytes += size;
      }
    };
  };
  const guarded = <T extends FuseMutationOptions>(settings: T): T => {
    if ("entries" in settings && settings.entries !== undefined) return fail("ENOTSUP");
    const ancestors = settings.ancestors?.map(binding => ({ parent: node(binding.parent), target: node(binding.ino), ...component(binding.name) }));
    if (!ancestors?.length) return { ...settings };
    const high = fuseAtomicInspections.get(upper), low = fuseAtomicInspections.get(lower);
    if (!high || !low) return fail("ENOTSUP");
    const inherited = (settings as T & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
    const guard = () => {
      inherited?.();
      for (const binding of ancestors) {
        const path = childPath(binding.parent, binding.name);
        if (binding.parent.lower && binding.target.lower
          && !low.matches(binding.parent.lower.ino, binding.bytes, binding.target.lower.ino)) fail("EAGAIN");
        const visibleUpper = binding.parent.upper && high.lookup(binding.parent.upper.ino, binding.bytes);
        if (visibleUpper) {
          if (!binding.target.upper || !high.matches(binding.parent.upper!.ino, binding.bytes, binding.target.upper.ino)) fail("EAGAIN");
        } else if (!lowerVisible(path) || !binding.parent.lower || !binding.target.lower
          || !low.matches(binding.parent.lower.ino, binding.bytes, binding.target.lower.ino)) fail("EAGAIN");
      }
    };
    guard();
    return { ...settings, ancestors: [], [fuseCommitGuard]: guard };
  };
  const maybe = async (side: Side | undefined, name: Uint8Array, options: FsOptions): Promise<FuseEntry | undefined> => {
    if (!side) return undefined;
    try { return await side.core.lookup(side.ino, name, options); }
    catch (error) { if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR")) return undefined; throw error; }
  };
  const matchesLowerBinding = async (side: Side, path: string, options: FsOptions): Promise<boolean> => {
    let binding: ResolvedFusePath;
    try { binding = await resolveFusePath(lower, path, { ...metadataOptions(options), root: lower.root, followFinal: false }); }
    catch (error) { if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR")) return false; throw error; }
    let failed = false;
    try {
      const identity = await resolveFuseIdentity(lower, binding.ino, metadataOptions(options)) ?? { domain: lower, node: binding.ino };
      return identity.domain === side.identity!.domain && identity.node === side.identity!.node;
    } catch (error) { failed = true; throw error; }
    finally { await finishCleanup(binding.forget, failed); }
  };
  const hiddenLinks = async (side: Side, entry: FuseEntry, remaining: bigint, options: FsOptions): Promise<bigint> => {
    if (entry.attr.type !== "directory") {
      const identity = await resolveFuseIdentity(lower, entry.ino, options) ?? { domain: lower, node: entry.ino };
      return identity.domain === side.identity!.domain && identity.node === side.identity!.node ? 1n : 0n;
    }
    const dh = await lower.opendir(entry.ino, options);
    let hidden = 0n, offset = 0n, failed = false;
    try {
      for (;;) {
        const page = await lower.readdir(entry.ino, dh, offset, 128, options);
        for (const item of page.entries) {
          const child = await maybe({ core: lower, ino: entry.ino }, item.name, options);
          if (child) {
            let childFailed = false;
            try { hidden += await hiddenLinks(side, child, remaining - hidden, options); }
            catch (error) { childFailed = true; throw error; }
            finally { await finishCleanup(() => lower.forget(child.ino, 1), childFailed); }
            if (hidden === remaining) return hidden;
          }
          offset = item.nextOffset;
        }
        if (page.eof) return hidden;
        if (!page.entries.length) fail("EIO");
      }
    } catch (error) { failed = true; throw error; }
    finally { await finishCleanup(() => lower.releasedir(entry.ino, dh), failed); }
  };
  const visibleLinkCount = async (entry: Node, side: Side, stat: FuseStat, options: FsOptions): Promise<bigint | undefined> => {
    if (!side.identity || stat.nlink === undefined || stat.nlink === 0n || !whiteouts.size) return stat.nlink;
    // Hidden-name accounting uses the same metadata-only traversal as quota
    // accounting; it must not impose directory read/search permissions on stat.
    const controls = { ...metadataOptions(options), [fuseQuotaCensus]: true };
    // Proving the sole link is still visible avoids scanning unrelated whiteouts.
    // Retained inodes whose name was removed or rebound still need reconciliation.
    if (stat.nlink === 1n && entry.parent && lowerChildrenVisible(entry.parent) && !whiteouts.has(entry.path)
      && await matchesLowerBinding(side, entry.path, controls)) return 1n;
    let hidden = 0n;
    // Directory whiteouts replace descendant markers. Count their current
    // subtrees too, including bindings added or rebound by external mutations.
    for (const path of whiteouts) {
      let binding: ResolvedFusePath;
      try { binding = await resolveFusePath(lower, path, { ...controls, root: lower.root, followFinal: false }); }
      catch (error) { if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR")) continue; throw error; }
      let failed = false;
      try { hidden += await hiddenLinks(side, binding, stat.nlink - hidden, controls); }
      catch (error) { failed = true; throw error; }
      finally { await finishCleanup(binding.forget, failed); }
      if (hidden === stat.nlink) return 0n;
    }
    return stat.nlink - hidden;
  };
  const qualify = (entry: Node, side: Side, stat: FuseStat, nlink = stat.nlink): FuseStat => {
    stat = copyFuseStat(stat);
    const backingNlink = stat.nlink;
    if (nlink !== undefined && nlink !== stat.nlink) stat = { ...stat, nlink };
    const lowerChange = side.identity && lowerChanges.get(side.identity.domain)?.get(side.identity.node);
    if (lowerChange) {
      if (stat.ctimeNs === undefined || stat.ctimeNs < lowerChange.ctimeNs) stat = { ...stat, ctimeNs: lowerChange.ctimeNs };
      if (stat.changeVersion !== undefined) stat = { ...stat, changeVersion: stat.changeVersion + lowerChange.version };
    }
    if (stat.type === "directory" && entry.directoryTimes) {
      const times = entry.directoryTimes;
      if (stat.mtimeNs === times.backingMtimeNs) stat = { ...stat, mtimeNs: times.mtimeNs };
      if (stat.ctimeNs === undefined || stat.ctimeNs < times.ctimeNs) stat = { ...stat, ctimeNs: times.ctimeNs };
    }
    // Neither backing count describes merged children or whiteouts. Signal an
    // unknown directory count without scanning. Removal belongs to this view,
    // even when the lower inode remains linked or the pathname is reused.
    if (stat.type === "directory") stat = { ...stat, nlink: entry.removedDirectory || stat.nlink === 0n ? 0n : 1n };
    const upperStat = side.core === upper ? stat : fuseAtomicInspections.get(upper)?.getattr(upper.root);
    const admission = { treeRemoval: false, recursiveRemoval: stat.type === "directory", snapshotRmdir: false,
      conditionalRemoval: stat.type === "directory" && upperStat?.conditionalRemoval === true
        && fuseAtomicInspections.has(upper) && fuseAtomicInspections.has(lower),
      treeCleanup: stat.type === "directory" && upperStat?.treeCleanup === true && !!upper.prepareTreeCleanup,
      anonymousFiles: stat.type === "directory" && upperStat?.anonymousFiles === true && !!upper.createAnonymous,
      atomicPublication: stat.type === "directory" && upperStat?.atomicPublication === true
        && (!entry.lower || fuseAtomicInspections.has(upper) && fuseAtomicInspections.has(lower)),
      preserveIdentityPublication: upperStat?.preserveIdentityPublication === true
        && (side.core === upper || stat.type === "directory" || backingNlink === 1n && entry.handles === 0),
    };
    if (!stat.revision) return { ...stat, ...admission };
    const cached = revisionCache.get(side.core)!;
    let revision = cached.get(stat.revision);
    const prior = revision && revisions.get(revision);
    if (!revision || prior?.revision !== stat.revision || prior.lowerChange !== lowerChange || prior.nlink !== stat.nlink || stat.type === "directory" && prior.generation !== generation) {
      revision = {} as FuseRevision;
      revisions.set(revision, { side, revision: stat.revision, nlink: stat.nlink, ...(lowerChange ? { lowerChange } : {}), ...(stat.type === "directory" ? { generation } : {}) });
      cached.set(stat.revision, revision);
    }
    return { ...stat, revision, ...admission };
  };
  const metadataOptions = (options: FsOptions): FsOptions => {
    const { expected: ignoredExpected, ...controls } = options as FsOptions & { expected?: FuseRevision | null };
    return controls;
  };
  const inspectBinding = (parent: Side | undefined, name: Uint8Array, side: Side | undefined): (() => void) | undefined => {
    const inspection = parent && fuseAtomicInspections.get(parent.core);
    if (!inspection) return;
    const revision = side && inspection.getattr(side.ino).revision;
    if (side && !revision) return;
    return () => {
      if (inspection.lookup(parent!.ino, name)?.revision !== revision
        || side && !inspection.matches(parent!.ino, name, side.ino)) fail("EAGAIN");
    };
  };
  const attr = async (entry: Node, options: FsOptions = {}): Promise<FuseStat> => {
    const side = selected(entry);
    const stat = await side.core.getattr(side.ino, undefined, metadataOptions(options));
    return qualify(entry, side, stat, await visibleLinkCount(entry, side, stat, options));
  };
  const accessEntry = async (entry: Node, mask: number, options: FsOptions): Promise<Node | undefined> => {
    if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL");
    const side = selected(entry);
    const { synchronization: ignoredSynchronization, ...controls } = options as FuseOpenOptions;
    if (entry.upper || !(mask & 2)) {
      await side.core.access(side.ino, mask, controls);
      return;
    }
    await side.core.access(side.ino, mask & ~2, controls);
    const stat = await side.core.getattr(side.ino, undefined, metadataOptions(options));
    if (stat.permissions && ((stat.mode! >> 6) & mask) !== mask) fail("EACCES");
    return entry.parent;
  };
  const access = async (entry: Node, mask: number, options: FsOptions): Promise<void> => {
    for (let current: Node | undefined = entry; current; mask = 3) {
      current = await accessEntry(current, mask, options);
    }
  };
  const describe = (entry: Node, stat: FuseStat): FuseEntry => ({ ino: entry.ino, attr: stat,
    ...(entry.boundary ? { boundary: entry.boundary.ino } : {}) });
  const retire = async (entry: Node): Promise<void> => {
    if (entry === root || entry.references || entry.handles || entry.dependents.size) return;
    nodes.delete(entry.ino);
    if (entry.parent?.children.get(decoder.decode(entry.name)) === entry) entry.parent.children.delete(decoder.decode(entry.name));
    let failed: unknown;
    for (const side of [entry.upper, entry.lower]) if (side) {
      try { await side.core.forget(side.ino, 1); } catch (error) { failed ??= error; }
    }
    if (entry.parent) {
      entry.parent.dependents.delete(entry);
      try { await retire(entry.parent); } catch (error) { failed ??= error; }
    }
    if (failed) throw failed;
  };
  const acquire = async (parent: Node, input: Uint8Array, options: FsOptions = {}): Promise<Node> => {
    const { bytes, name } = component(input), path = childPath(parent, name);
    const upperParent = parent.upper, priorUpper = parent.children.get(name)?.upper;
    const authority = selected(parent);
    if ((await authority.core.getattr(authority.ino, undefined, metadataOptions(options))).type !== "directory") fail("ENOTDIR");
    await access(parent, 1, options);
    let high: FuseEntry | undefined, low: FuseEntry | undefined;
    try {
      high = await maybe(parent.upper, bytes, options);
      if ((!high || high.attr.type === "directory") && lowerChildrenVisible(parent) && !whiteouts.has(path)) low = await maybe(parent.lower, bytes, options);
      if (!high && !low) fail("ENOENT");
      // Resolve before inspecting the shared binding: another acquisition may
      // publish its node while identity resolution is suspended.
      const identity = low && low.attr.type !== "directory"
        ? await resolveFuseIdentity(lower, low.ino, options) ?? { domain: lower, node: low.ino } : undefined;
      const prior = parent.children.get(name);
      if (!high && (parent.upper !== upperParent || prior?.upper !== priorUpper)) {
        if (low) { const owned = low; low = undefined; await lower.forget(owned.ino, 1); }
        return acquire(parent, bytes, options);
      }
      if (high && prior && !prior.upper && mutating) fail("EAGAIN");
      if (prior && (high ? prior.upper?.ino === high.ino : !prior.upper && prior.lower?.ino === low?.ino)) {
        // Retiring the last child or handle may overlap these duplicate forgets.
        prior.references++;
        try {
          if (high) { const owned = high; high = undefined; await upper.forget(owned.ino, 1); }
          if (low) { const owned = low; low = undefined; await lower.forget(owned.ino, 1); }
        } catch (error) {
          await cleanupAfterFailure(() => forget(prior, 1));
          throw error;
        }
        if (!high && prior.upper !== priorUpper) { await forget(prior, 1); return acquire(parent, bytes, options); }
        return prior;
      }
      if (prior) await releaseProvenance(prior);
      const entry: Node = { ino: {} as FuseInode, parent, name: bytes, path,
        ...(high ? { upper: { core: upper, ino: high.ino } } : {}),
        ...(low ? { lower: { core: lower, ino: low.ino, identity } } : {}), references: 1, dependents: new Set(), handles: 0, children: new Map() };
      const backingEntry = high ?? low!, backingSide = high ? "upper" : "lower";
      if (parent.boundary) entry.boundary = parent.boundary;
      if (backingEntry.boundary) {
        if (backingEntry.boundary === backingEntry.ino) entry.boundary = entry;
        else {
          let ancestor: Node | undefined = parent;
          while (ancestor && ancestor[backingSide]?.ino !== backingEntry.boundary) ancestor = ancestor.parent;
          if (!ancestor) throw new FsError("ENOTSUP");
          if (!entry.boundary || isPathWithin(entry.boundary.path, ancestor.path)) entry.boundary = ancestor;
        }
      }
      nodes.set(entry.ino, entry); parent.children.set(name, entry); parent.dependents.add(entry);
      return entry;
    } catch (error) {
      if (high) await cleanupAfterFailure(() => upper.forget(high!.ino, 1));
      if (low) await cleanupAfterFailure(() => lower.forget(low!.ino, 1));
      throw error;
    }
  };
  const forget = async (entry: Node, count: number): Promise<void> => {
    if (!Number.isSafeInteger(count) || count < 0 || count > entry.references) fail("EINVAL");
    entry.references -= count; await retire(entry);
  };
  const releaseProvenance = async (removed?: Node): Promise<void> => {
    // Copied proofs retain their ancestors through dependents. Capture children
    // before forgetting an entry, which can retire it and detach it from its parent.
    const pending = [removed ?? root];
    while (pending.length) {
      const entry = pending.pop()!;
      for (const child of entry.dependents) pending.push(child);
      const origin = linkOrigins.get(entry);
      if (origin) {
        linkOrigins.delete(entry);
        await cleanupAfterFailure(origin.source.forget);
        await cleanupAfterFailure(() => forget(entry, 1));
      }
      if (copiedBoundaries.delete(entry)) await cleanupAfterFailure(() => forget(entry, 1));
      if (changedDirectories.delete(entry)) await cleanupAfterFailure(() => forget(entry, 1));
    }
  };
  const prepareLinkOrigin = async (entry: Node, options: FsOptions): Promise<LinkOrigin> => {
    const side = entry.lower!, source = await resolveFusePath(lower, entry.path, { ...options, followFinal: false });
    let retained = false;
    try {
      if (source.ino !== side.ino) fail("EAGAIN");
      const bytes = await lower.readlink(side.ino, options);
      let target: string;
      try { target = decoder.decode(bytes); } catch { return fail("ENOTSUP"); }
      const canonical = normalizePath(target, dirname(entry.path));
      let resolved: ResolvedFusePath | undefined;
      try { resolved = await resolveFusePath(lower, entry.path, options); }
      catch (error) {
        // Copying the link itself does not require a resolvable target. Keep its
        // lower proof so confirmFollow still validates ordinary dereferences.
        if (!isFsError(error, "ENOENT") && !isFsError(error, "ENOTDIR") && !isFsError(error, "ELOOP")
          && !isFsError(error, "ENAMETOOLONG")) throw error;
      }
      if (resolved) {
        let failed = false;
        try {
          if (decoder.decode(resolved.canonicalPath.bytes()) !== canonical) fail("ENOTSUP");
          for (const binding of resolved.ancestors) if (binding.ino !== side.ino
            && (await lower.getattr(binding.ino, undefined, metadataOptions(options))).type === "symlink") fail("ENOTSUP");
        } catch (error) { failed = true; throw error; }
        finally { await finishCleanup(resolved.forget, failed); }
      }
      retained = true;
      return { source, target, canonical, moves: [] };
    } finally { if (!retained) await finishCleanup(source.forget, true); }
  };
  const adoptUpper = (parent: Node, bytes: Uint8Array, name: string, acquired: FuseEntry): Node => {
    const entry: Node = { ino: {} as FuseInode, parent, name: bytes, path: childPath(parent, name),
      upper: { core: upper, ino: acquired.ino }, references: 1, dependents: new Set(), handles: 0, children: new Map() };
    if (parent.boundary) entry.boundary = parent.boundary;
    nodes.set(entry.ino, entry); parent.children.set(name, entry); parent.dependents.add(entry);
    return entry;
  };
  const ensureUpper = async (entry: Node, options: FsOptions, ownCleanup = false, size?: bigint, copies?: Array<{ entry: Node; side: Side }>): Promise<Side> => {
    if (entry.upper) return entry.upper;
    if (!entry.parent || !entry.lower) return fail("EBADF");
    if (entry.parent.children.get(decoder.decode(entry.name)) !== entry
      || !lowerChildrenVisible(entry.parent) || whiteouts.has(entry.path)) return fail("ENOENT");
    const guard = (options as FsOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
    options = { ...(options.removal === undefined ? {} : { removal: options.removal }), [budgetKey]: Reflect.get(options, budgetKey), ...(options.signal ? { signal: options.signal } : {}),
      ...(options.pathLimits ? { pathLimits: options.pathLimits } : {}),
      ...(guard ? { [fuseCommitGuard]: guard } : {}) } as FsOptions;
    const source = entry.lower;
    const before = await source.core.getattr(source.ino, undefined, metadataOptions(options));
    const visible = qualify(entry, source, before);
    if (before.type !== "directory" && before.nlink !== undefined && before.nlink > 1n)
      throw new FsError("ENOTSUP", { syscall: "copyUp", message: "Cannot copy a lower file with multiple hardlinks without splitting its aliases" });
    const times = { ...(before.atimeNs === undefined ? {} : { atimeNs: before.atimeNs }),
      ...(visible.mtimeNs === undefined ? {} : { mtimeNs: visible.mtimeNs }) };
    const origin = before.type === "symlink" ? await prepareLinkOrigin(entry, options) : undefined;
    try {
      // Each recursive copy checks its immediate parent before descending. This
      // validates the whole chain before creating anything, without rescanning it.
      await accessEntry(entry.parent, 3, options);
      const parent = await ensureUpper(entry.parent, options, false, undefined, copies);
      let copied: FusePublishedEntry;
      if (before.type === "directory") {
        if (!upper.mkdir) return fail("ENOTSUP");
        copied = await upper.mkdir(parent.ino, entry.name, (before.mode ?? 0o755) & 0o7777, { ...options, ...(ownCleanup ? { ownCleanup: true } : {}) });
      } else if (before.type === "symlink") {
        if (!upper.symlink) return fail("ENOTSUP");
        copied = await upper.symlink(parent.ino, entry.name, new TextEncoder().encode(origin!.target), options);
      } else if (before.type === "file") {
        if (!upper.publish) return fail("ENOTSUP");
        const fh = await source.core.open(source.ino, { access: "read", signal: options.signal,
          pathLimits: options.pathLimits, [budgetKey]: Reflect.get(options, budgetKey) } as FuseOpenOptions);
        try {
          copied = await upper.publish(parent.ino, entry.name, (async function* () {
            let offset = 0n;
            // Truncate only needs the surviving prefix; discarded bytes must not
            // consume the upper provider's file limit or the copy-up budget.
            while (size === undefined || offset < size) {
              const length = size !== undefined && size - offset < 65536n ? Number(size - offset) : 65536;
              let bytes = await source.core.read(source.ino, fh, offset, length, options);
              if (!bytes.length) break;
              // Keep truncate publication's admitted chunk count even when a
              // provider returns short reads. Allocate only for fragmented reads.
              const remaining = before.size - offset;
              const wanted = remaining < BigInt(length) ? Number(remaining) : length;
              if (size !== undefined && bytes.length < wanted) {
                const joined = new Uint8Array(wanted);
                joined.set(bytes);
                let filled = bytes.length;
                while (filled < wanted) {
                  const next = await source.core.read(source.ino, fh, offset + BigInt(filled), wanted - filled, options);
                  if (!next.length) break;
                  joined.set(next, filled); filled += next.length;
                }
                bytes = joined.subarray(0, filled);
              }
              offset += BigInt(bytes.length);
              if (maxBufferBytes !== Infinity && offset > BigInt(maxBufferBytes)) fail("EFBIG");
              yield bytes;
            }
            if (!before.revision) fail("EAGAIN");
            await source.core.getattr(source.ino, fh, { ...metadataOptions(options), expected: before.revision! });
          })(), { ...options, expected: null, maxBytes: maxBufferBytes, mode: (before.mode ?? 0o666) & 0o7777,
            ...times, ...(ownCleanup ? { ownCleanup: true } : {}) });
        } finally { await source.core.release(source.ino, fh); }
      } else return fail("ENOTSUP");
      entry.upper = { core: upper, ino: copied.ino, copy: copied };
      copies?.push({ entry, side: entry.upper });
      if (entry.boundary === entry && !copiedBoundaries.has(entry)) {
        copiedBoundaries.add(entry); entry.references++;
      }
      if (origin) { linkOrigins.set(entry, origin); entry.references++; }
      if (before.type !== "file" && upper.setattr) {
        entry.upper.copy = { ...copied, attr: await upper.setattr(copied.ino, times, undefined, options) };
      }
      // Directory handles and revisions still expire after a backing copy.
      generation++;
      return entry.upper;
    } catch (error) {
      if (origin && !linkOrigins.has(entry)) await finishCleanup(origin.source.forget, true);
      throw error;
    }
  };
  const file = (ino: FuseInode, fh: FuseFileHandle): File => {
    const held = files.get(fh);
    if (!held || held.node.ino !== ino) return fail("EBADF");
    return held;
  };
  const directory = (ino: FuseInode, dh: FuseDirectoryHandle): Directory => {
    const held = directories.get(dh);
    if (!held || held.node.ino !== ino) return fail("EBADF");
    return held;
  };
  const keepFile = (entry: Node, side: Side, fh: FuseFileHandle): FuseFileHandle => {
    const token = {} as FuseFileHandle;
    files.set(token, { node: entry, side, fh }); entry.handles++;
    return token;
  };
  const readDirectory = async (held: Directory, cursor: DirectoryCursor, maximum: number, options: FsOptions): Promise<FuseDirectoryEntry[]> => {
    const result: FuseDirectoryEntry[] = [];
    while (cursor.phase < 2 && result.length < maximum) {
      const layer = cursor.phase === 0 ? held.upper : held.lower;
      if (!layer) { cursor.phase++; cursor.offset = cursor.anchor = cursor.distance = 0n; cursor.window = 1n; continue; }
      const remaining = Math.min(128, maximum - result.length);
      const page = await layer.side.core.readdir(layer.side.ino, layer.dh, cursor.offset, remaining, options);
      if (page.entries.length > remaining || !page.entries.length && !page.eof) fail("EIO");
      for (const entry of page.entries) {
        if (typeof entry.nextOffset !== "bigint" || entry.nextOffset <= 0n || entry.nextOffset >= 2n ** 64n
          || entry.nextOffset === cursor.offset || entry.nextOffset === cursor.anchor) fail("EIO");
        cursor.offset = entry.nextOffset;
        // Brent's cycle detector retains constant space across returned pages,
        // including entries hidden by the upper layer or whiteouts.
        cursor.distance++;
        if (cursor.distance === cursor.window) {
          cursor.anchor = cursor.offset; cursor.distance = 0n; cursor.window *= 2n;
        }
        let parsed: ReturnType<typeof component>;
        try { parsed = component(entry.name); }
        catch (error) { if (isFsError(error, "EINVAL") || isFsError(error, "ENAMETOOLONG")) fail("EIO"); throw error; }
        const { bytes, name } = parsed, path = childPath(held.node, name);
        if (cursor.phase === 1 && (!lowerChildrenVisible(held.node) || whiteouts.has(path))) continue;
        if (cursor.phase === 1) {
          const high = await maybe(held.node.upper, bytes, options);
          if (high) { await upper.forget(high.ino, 1); continue; }
        }
        cursor.ordinal++;
        result.push({ ...entry, name: bytes, nextOffset: cursor.ordinal });
      }
      if (page.eof) { cursor.phase++; cursor.offset = cursor.anchor = cursor.distance = 0n; cursor.window = 1n; }
    }
    options.signal?.throwIfAborted();
    return result;
  };
  const invalidate = (): void => { generation++; visibilityGeneration++; };
  const changedDirectory = (entry: Node, before: FuseStat): void => {
    const now = BigInt(Date.now()) * 1000000n;
    entry.directoryTimes = { backingMtimeNs: before.mtimeNs, mtimeNs: now, ctimeNs: now };
    // Whiteouts outlive caller lookups. Retain their parent's metadata with the
    // inode, bounded by whiteout parents, until removal/replacement or destroy.
    if (!changedDirectories.has(entry)) { changedDirectories.add(entry); entry.references++; }
  };
  const keepCleanup = (entry: Node, backing: FuseTreeCleanup): FuseTreeCleanup => {
    entry.handles++;
    let completion: Promise<void> | undefined;
    const finish = (remove: boolean, options: FsOptions): Promise<void> => completion ??= mutate({}, async () => {
      cleanups.delete(cleanup);
      let failed: unknown;
      try {
        if (remove) {
          let commitWhiteout: () => void;
          const guards: Array<() => void> = [];
          try { commitWhiteout = prepareWhiteouts(needsWhiteout(entry.parent, entry.name, entry.path, guards) ? [entry.path] : [], [entry.path], true); }
          catch (error) { await backing.close().catch(() => undefined); throw error; }
          const inherited = (options as FsOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          const controls = { ...options, [fuseCommitGuard]: () => { inherited?.(); for (const check of guards) check(); } };
          await backing.remove(controls);
          commitWhiteout(); opaque.delete(entry.path); invalidate();
          await releaseProvenance(entry);
        } else await backing.close();
      } catch (error) { failed = error; }
      finally {
        entry.handles--;
        try { await retire(entry); } catch (error) { failed ??= error; }
      }
      if (failed) throw failed;
    });
    const cleanup: FuseTreeCleanup = { remove: (options = {}) => finish(true, options), close: () => finish(false, {}) };
    cleanups.set(cleanup, entry); return cleanup;
  };
  const materialize = async (entry: Node, options: FsOptions, guards: Array<() => void>, retained: Node[], copies: Array<{ entry: Node; side: Side }>): Promise<void> => {
    entry.references++; retained.push(entry);
    if (entry.upper && (!entry.lower || entry.parent && !lowerChildrenVisible(entry.parent) || whiteouts.has(entry.path))) return;
    if (entry.lower) {
      const side = entry.lower, check = inspectBinding(entry.parent?.lower, entry.name, side);
      const before = await side.core.getattr(side.ino, undefined, metadataOptions(options));
      if (!entry.upper || before.type === "directory") {
        if (!check || !fuseAtomicInspections.has(upper)) fail("ENOTSUP");
        guards.push(check!);
      }
    }
    const original = entry.upper, side = await ensureUpper(entry, options, true);
    if (!original) copies.push({ entry, side });
    if ((await attr(entry, options)).type !== "directory") return;
    const dh = await core.opendir(entry.ino, options);
    const children: FuseDirectoryEntry[] = [];
    try {
      const held = directory(entry.ino, dh), cursor: DirectoryCursor = { ordinal: 0n, phase: 0, offset: 0n, anchor: 0n, distance: 0n, window: 1n };
      let retainedBytes = 0;
      while (cursor.phase < 2) {
        const page = await readDirectory(held, cursor, 128, options);
        for (const child of page) {
          retainedBytes += child.name.byteLength + 64;
          if (retainedBytes > maxBufferBytes) fail("EFBIG");
          children.push(child);
        }
      }
    }
    finally { await core.releasedir(entry.ino, dh); }
    for (const item of children) {
      const child = await acquire(entry, item.name, options);
      try { await materialize(child, options, guards, retained, copies); }
      finally { await forget(child, 1); }
    }
  };
  const publishEntry = async (parent: FuseInode, input: Uint8Array, content: { source: ByteSource } | { target: Uint8Array }, options: FusePublicationOptions): Promise<FusePublishedEntry> => {
    if ("target" in content && (!content.target.length || content.target.includes(0))) return fail("EINVAL");
    if (options.remove !== undefined) return fail("ENOTSUP");
    options = guarded(options);
    const parentNode = node(parent), { bytes, name } = component(input);
    const backup = options.backup && guarded(options.backup);
    if (backup && ("target" in content && !backup.rename || options.preserveIdentity || options.expected === null)) return fail("EINVAL");
    if (backup && node(backup.parent) !== parentNode) return fail("ENOTSUP");
    const backupName = backup && component(backup.name);
    if (backupName?.name === name) return fail("EINVAL");
    let existing: Node | undefined, priorBackup: Node | undefined, copied: Side | undefined;
    let committed = false;
    try {
      const prepared = await mutate(options, async () => {
        try { existing = await acquire(parentNode, bytes, options); } catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
        const lowerCheck = inspectBinding(parentNode.lower, bytes, existing?.lower);
        const observed = existing && await core.getattr(existing.ino, undefined, {
          ...metadataOptions(options), ...(options.expected ? { expected: options.expected } : {}),
        });
        const originallyUpper = existing?.upper;
        if (options.preserveIdentity && (!existing || "target" in content || !existing.upper
          && (observed?.nlink !== 1n || existing.handles !== 0 || observed.preserveIdentityPublication !== true))) fail("ENOTSUP");
        if (options.expected === null) { if (existing) fail("EEXIST"); }
        else if (!existing) fail("EAGAIN");
        if (backup?.rename && !originallyUpper) return fail("ENOTSUP");
        if (observed && observed.type !== "file" && (!("target" in content) && !backup?.rename || observed.type !== "symlink")) fail("EINVAL");
        let backupStat: FuseStat | undefined, backupCheck: (() => void) | undefined;
        if (backup) {
          try { priorBackup = await acquire(parentNode, backupName!.bytes, backup); } catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
          backupCheck = inspectBinding(parentNode.lower, backupName!.bytes, priorBackup?.lower);
          backupStat = priorBackup && await core.getattr(priorBackup.ino, undefined, {
            ...metadataOptions(backup), ...(backup.expected ? { expected: backup.expected } : {}),
          });
          if (backupStat?.type === "directory") fail("EISDIR");
          if (backup.expected === null) { if (priorBackup) fail("EEXIST"); }
          else if (!priorBackup) fail("EAGAIN");
        }
        const guards: (() => void)[] = [];
        for (const settings of [options, backup]) {
          const guard = (settings as (FuseMutationOptions & { [fuseCommitGuard]?: () => void }) | undefined)?.[fuseCommitGuard];
          if (guard) guards.push(guard);
        }
        for (const target of [{ entry: existing, check: lowerCheck, bytes, name },
          ...(backupName ? [{ entry: priorBackup, check: backupCheck, ...backupName }] : [])]) {
          const lowerTarget = !target.entry?.upper;
          const visible = lowerVisible(childPath(parentNode, target.name));
          guards.push(() => {
            const path = childPath(parentNode, target.name);
            if (lowerTarget && lowerVisible(path) !== visible
              || target.entry && parentNode.children.get(target.name) !== target.entry) fail("EAGAIN");
          });
          if (lowerTarget && parentNode.lower && visible) {
            if (!target.check || !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
            guards.push(target.check);
          }
        }
        const guard = () => { for (const check of guards) check(); };
        const controls = { ...options, [fuseCommitGuard]: guard };
        if ("target" in content ? !upper.publishSymlink : !upper.publish) return fail("ENOTSUP");
        const destination = await ensureUpper(parentNode, controls);
        if ((backup || options.preserveIdentity) && !existing!.upper) {
          copied = await ensureUpper(existing!, controls, true);
          if (!copied.copy?.cleanup) return fail("ENOTSUP");
        }
        const high = existing?.upper;
        const expected = high ? originallyUpper ? revisions.get(options.expected!)!.revision : high.copy?.attr.revision : null;
        if (high && !expected) return fail("ENOTSUP");
        return { destination, controls: {
          ...controls, expected: expected!,
          maxBytes: Math.min(options.maxBytes ?? Infinity, maxBufferBytes),
          ...(backup ? { backup: { ...backup, parent: destination.ino, name: backupName!.bytes,
            expected: priorBackup?.upper ? revisions.get(backup.expected!)!.revision : null,
            ancestors: [], [fuseCommitGuard]: guard } } : {}),
        } };
      });
      // Producers may use this overlay for scratch files. The backing commit
      // checks every retained destination/lower/ancestor guard after consumption.
      const published: FusePublishedEntry = "target" in content
        ? await upper.publishSymlink!(prepared.destination.ino, bytes, content.target, prepared.controls)
        : await upper.publish!(prepared.destination.ino, bytes, content.source, prepared.controls);
      committed = true;
      if (options.preserveIdentity) {
        const result = existing!;
        result.references++;
        await cleanupAfterFailure(() => upper.forget(published.ino, 1));
        return { ...describe(result, qualify(result, result.upper!, published.attr)),
          ...(published.cleanup ? { cleanup: keepCleanup(result, published.cleanup) } : {}) };
      }
      if (backup?.rename && existing) {
        existing.name = backupName!.bytes; existing.path = childPath(parentNode, backupName!.name);
        parentNode.children.set(backupName!.name, existing);
      }
      const result = adoptUpper(parentNode, bytes, name, published);
      invalidate();
      if (existing && !backup?.rename) await releaseProvenance(existing);
      if (priorBackup) await releaseProvenance(priorBackup);
      return { ...describe(result, qualify(result, result.upper!, published.attr)),
        ...(published.cleanup ? { cleanup: keepCleanup(result, published.cleanup) } : {}) };
    } finally {
      if (copied?.copy?.cleanup) {
        const owned = copied;
        await cleanupAfterFailure(() => mutate({}, async () => {
          // A producer may have opened the copy while publication was consuming
          // its stream. That handle now owns the upper inode independently.
          if (committed || existing!.handles) return owned.copy!.cleanup!.close();
          try { await owned.copy!.cleanup!.remove(); }
          catch (error) { if (isFsError(error, "EAGAIN")) return; throw error; }
          if (existing!.upper === owned) delete existing!.upper;
          await upper.forget(owned.ino, 1);
        }));
      }
      if (priorBackup) await cleanupAfterFailure(() => forget(priorBackup!, 1));
      if (existing) await cleanupAfterFailure(() => forget(existing!, 1));
    }
  };

  const core: FuseFileSystem = {
    root: root.ino,
    async destroy() {
      await releaseProvenance();
      for (const changes of lowerChanges.values()) for (const change of changes.values())
        await cleanupAfterFailure(() => forget(change.entry, 1));
      lowerChanges.clear();
    },
    async lookup(parent, name, options = {}) {
      const entry = await acquire(node(parent), name, options);
      try { return describe(entry, await attr(entry, options)); }
      catch (error) { await cleanupAfterFailure(() => forget(entry, 1)); throw error; }
    },
    forget(ino, count) { return forget(node(ino), count); },
    async access(ino, mask, options = {}) {
      const entry = node(ino);
      await admitSynchronization(entry, (mask & 2) !== 0, options);
      await access(entry, mask, options);
    },
    async getattr(ino, fh, options: FuseGetattrOptions & FuseIdentityOptions = {}) {
      const { [fuseGetattrBacking]: backings, ...controls } = options;
      controls.signal?.throwIfAborted();
      const held = fh === undefined ? undefined : file(ino, fh), entry = held?.node ?? node(ino);
      const backing = backings?.get(core);
      const side = held?.side ?? (backing === undefined ? selected(entry)
        : backing === entry.lower ? entry.lower : backing === entry.upper ? entry.upper : fail("EBADF"));
      const expected = options.expected === undefined ? undefined : revisions.get(options.expected);
      const lowerChange = side.identity && lowerChanges.get(side.identity.domain)?.get(side.identity.node);
      if (options.expected !== undefined && (!expected || expected.side.core !== side.core
        || expected.lowerChange !== lowerChange
        || expected.generation !== undefined && expected.generation !== generation)) fail("EAGAIN");
      const stat = await side.core.getattr(side.ino, held?.fh, { ...metadataOptions(options), ...(expected ? { expected: expected.revision } : {}) });
      const qualified = qualify(entry, side, stat, await visibleLinkCount(entry, side, stat, controls));
      if (expected && side.identity && whiteouts.size) await side.core.getattr(side.ino, held?.fh, { ...metadataOptions(options), expected: expected.revision });
      options.signal?.throwIfAborted();
      if (expected && (expected.nlink !== qualified.nlink || !held && (selected(entry).core !== side.core || selected(entry).ino !== side.ino)
        || expected.lowerChange !== (side.identity && lowerChanges.get(side.identity.domain)?.get(side.identity.node))
        || expected.generation !== undefined && expected.generation !== generation)) fail("EAGAIN");
      return qualified;
    },
    async getxattr(ino, name, options) {
      const side = selected(node(ino));
      if (!side.core.getxattr) return fail("ENOTSUP");
      return side.core.getxattr(side.ino, name, options);
    },
    async listxattr(ino, options) {
      const side = selected(node(ino));
      if (!side.core.listxattr) return fail("ENOTSUP");
      return side.core.listxattr(side.ino, options);
    },
    async setIoFlags(ino, fh, flags, options) {
      const held = file(ino, fh);
      if (!held.side.core.setIoFlags) return fail("ENOTSUP");
      // Overlay-visible links can exceed the selected backing inode's link count.
      if (flags.has("nolinks") && (await core.getattr(ino, fh, options)).nlink! > 1n) return fail("EMLINK");
      return held.side.core.setIoFlags(held.side.ino, held.fh, flags, options);
    },
    async ioctl(ino, fh, operation, input, options) {
      const held = file(ino, fh);
      if (!held.side.core.ioctl) return fail("ENOTSUP");
      return held.side.core.ioctl(held.side.ino, held.fh, operation, input, options);
    },
    async getpath(ino, options = {}) {
      const side = selected(node(ino));
      if (!side.core.getpath) return fail("ENOTSUP");
      const path = await side.core.getpath(side.ino, options);
      const resolved = await resolveFusePath(core, path, options);
      try {
        const visible = selected(node(resolved.ino));
        if (visible.core !== side.core || visible.ino !== side.ino) fail("ENOENT");
        return path;
      } finally { await resolved.forget(); }
    },
    async readAll(ino, maxBytes, options = {}) {
      options = { ...options };
      const entry = node(ino);
      return mutate(options, async () => {
        const side = selected(entry);
        if (!side.core.readAll) fail("ENOTSUP");
        await access(entry, 4, options);
        return side.core.readAll!(side.ino, maxBytes, options);
      });
    },
    async openReadRange(ino, start, endExclusive, options = {}) {
      options = { ...options };
      const entry = node(ino);
      return mutate(options, async () => {
        const side = selected(entry);
        if (!side.core.openReadRange) fail("ENOTSUP");
        await access(entry, 4, options);
        return keepFile(entry, side, await side.core.openReadRange!(side.ino, start, endExclusive, options));
      });
    },
    async openSnapshot(ino, options = {}) {
      options = { ...options };
      const entry = node(ino);
      return mutate(options, async () => {
        const side = selected(entry);
        if (!side.core.openSnapshot) fail("ENOTSUP");
        await access(entry, 4, options);
        return keepFile(entry, side, await side.core.openSnapshot!(side.ino, options));
      });
    },
    async open(ino, options = {}) {
      options = guarded(options);
      if (options.writeOperation !== undefined && options.writeOperation !== "write" && options.writeOperation !== "append") fail("EINVAL");
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      const entry = node(ino), requested = options.access ?? "read";
      if (options.synchronization !== undefined && !(requested === "read" ? selected(entry).core : upper).fsync) fail("ENOTSUP");
      if (options.writeOperation !== undefined && !(requested === "read" ? selected(entry).core : upper)[options.writeOperation]) fail("ENOTSUP");
      const operation = async () => {
        if (requested !== "read" && (await attr(entry, options)).type === "directory") fail("EISDIR");
        const current = selected(entry);
        await admitSynchronization(entry, requested !== "read", options);
        await access(entry, requested === "read" ? 4 : requested === "write" ? 2 : 6, options);
        const side = requested === "read" ? current : await ensureUpper(entry, options);
        return keepFile(entry, side, await side.core.open(side.ino, options));
      };
      return mutate(options, operation);
    },
    async fileInfo(ino, fh, options) { const held = file(ino, fh); if (!held.side.core.fileInfo) return fail("ENOTSUP"); return held.side.core.fileInfo(held.side.ino, held.fh, options); },
    async seekEnd(ino, fh, options) { const held = file(ino, fh); if (!held.side.core.seekEnd) return fail("ENOTSUP"); return held.side.core.seekEnd(held.side.ino, held.fh, options); },
    async probeRead(ino, fh, options) { const held = file(ino, fh); if (!held.side.core.probeRead) return fail("ENOTSUP"); return held.side.core.probeRead(held.side.ino, held.fh, options); },
    read(ino, fh, offset, size, options) { const held = file(ino, fh); return held.side.core.read(held.side.ino, held.fh, offset, size, options); },
    async write(ino, fh, offset, bytes, options = {}) { const held = file(ino, fh); if (!held.side.core.write) return fail("ENOTSUP"); return held.side.core.write(held.side.ino, held.fh, offset, bytes, guarded(options)); },
    async append(ino, fh, bytes, options = {}) { const held = file(ino, fh); if (!held.side.core.append) return fail("ENOTSUP"); return held.side.core.append(held.side.ino, held.fh, bytes, guarded(options)); },
    async setattr(ino, changes, fh, options = {}) {
      const entry = node(ino), held = fh === undefined ? undefined : file(ino, fh);
      const retained = new Set([entry, ...(options.ancestors ?? []).flatMap(binding => [node(binding.parent), node(binding.ino)])]);
      options = guarded(options);
      const operation = async () => {
        if (!upper.setattr) return fail("ENOTSUP");
        if (held?.side.core === lower && changes.size !== undefined) fail("EBADF");
        const originalSide = held?.side ?? selected(entry);
        const check = originalSide.core === lower ? inspectBinding(entry.parent?.lower, entry.name, originalSide) : undefined;
        const expected = options.expected === undefined ? undefined : revisions.get(options.expected);
        if (options.expected !== undefined) await core.getattr(ino, fh, options);
        if (changes.size !== undefined && originalSide.core === lower) {
          if (typeof changes.size !== "bigint" || changes.size < 0n) fail("EINVAL");
          const before = await originalSide.core.getattr(originalSide.ino, undefined, metadataOptions(options));
          if (before.type !== "file") fail(before.type === "directory" ? "EISDIR" : "EINVAL");
          // Admit the complete prospective file before copying any ancestor.
          // Rejected copy-up must not change even the upper parent's timestamps.
          let destination = entry;
          const names: Uint8Array[] = [];
          while (!destination.upper) { names.push(destination.name); destination = destination.parent!; }
          const copiedSize = before.size < changes.size ? before.size : changes.size;
          await upper.access(destination.upper.ino, 2, { ...options, appendBytes: changes.size,
            copyUp: { names: names.reverse(), size: copiedSize, chunks: Number((copiedSize + 65535n) / 65536n) } });
        }
        if (expected?.side.core === lower && (!check || !fuseAtomicInspections.has(upper))) fail("ENOTSUP");
        const ancestorGuard = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
        const controls = { ...options,
          ...(expected?.side.core === lower ? { [fuseCommitGuard]: () => { ancestorGuard?.(); check!(); } } : {}) };
        const copies: Array<{ entry: Node; side: Side }> = [];
        let committed = false;
        try {
          const side = held?.side.core === upper ? held.side : await ensureUpper(entry, controls, changes.size !== undefined, changes.size,
            changes.size === undefined ? undefined : copies);
          if (!side.core.setattr) return fail("ENOTSUP");
          const revision = expected && (expected.side.core === side.core ? expected.revision : side.copy?.attr.revision);
          if (expected && !revision) return fail("ENOTSUP");
          const stat = await side.core.setattr(side.ino, changes, held?.side === side ? held.fh : undefined,
            { ...controls, ...(revision ? { expected: revision } : {}) });
          committed = true;
          if (changes.mtimeNs !== undefined) delete entry.directoryTimes;
          return qualify(entry, side, stat);
        } finally {
          // Retire children before their copied ancestors, including when the
          // file publication itself failed. Never recursively remove a directory:
          // concurrent children or replacement bindings belong to other callers.
          for (const { entry: copied, side } of copies.reverse()) {
            await cleanupAfterFailure(async () => {
              if (committed) return side.copy?.cleanup?.close();
              try {
                if (side.copy?.attr.type === "directory") {
                  try {
                    const check = inspectBinding(copied.parent!.upper, copied.name, side);
                    if (!check || !upper.rmdir) return;
                    await upper.rmdir(copied.parent!.upper!.ino, copied.name, { [fuseCommitGuard]: check } as FsOptions);
                  } finally { await side.copy.cleanup?.close(); }
                } else if (side.copy?.attr.type === "file" && side.copy.cleanup) await side.copy.cleanup.remove();
                else { await side.copy?.cleanup?.close(); return; }
              } catch (error) { if (isFsError(error, "EAGAIN") || isFsError(error, "ENOTEMPTY")) return; throw error; }
              await releaseProvenance(copied);
              if (copied.upper === side) delete copied.upper;
              await upper.forget(side.ino, 1);
            });
          }
        }
      };
      for (const retainedNode of retained) retainedNode.references++;
      try { return await mutate(options, operation); }
      finally { for (const retainedNode of retained) await cleanupAfterFailure(() => forget(retainedNode, 1)); }
    },
    async flush(ino, fh, options) { const held = file(ino, fh); if (!held.side.core.flush) return fail("ENOTSUP"); await held.side.core.flush(held.side.ino, held.fh, options); },
    async fsync(ino, fh, dataOnly, options) { const held = file(ino, fh); if (!held.side.core.fsync) return fail("ENOTSUP"); await held.side.core.fsync(held.side.ino, held.fh, dataOnly, options); },
    async release(ino, fh, options) { const held = file(ino, fh); files.delete(fh); try { await held.side.core.release(held.side.ino, held.fh, options); } finally { held.node.handles--; await retire(held.node); } },
    async confirmFollow(proof, options = {}) {
      options.signal?.throwIfAborted();
      const entry = node(proof.link.ino), parent = node(proof.link.parent), scope = node(proof.root);
      const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
      if (entry.parent !== parent || !sameBytes(entry.name, proof.link.name)) fail("EAGAIN");
      const side = selected(entry), layer = side.core === upper ? "upper" : "lower";
      if (side.core === lower && entry.boundary === scope && scope !== root && !proof.absolutePrefix
        && (await lower.readlink(side.ino, options))[0] === 47) fail("ENOTSUP");
      const layerRoot = scope[layer]?.ino, owner = parent[layer]?.ino;
      if (!layerRoot || !owner) return fail("ENOENT");
      const origin = linkOrigins.get(entry), prefix = entry.path.slice(scope.path === "/" ? 0 : scope.path.length) || "/";
      let confirmed;
      try {
        // A copied link keeps its lower authority: check its current upper binding
        // here, then replay the complete operand against the retained origin below.
        confirmed = origin
          ? await resolveFusePath(side.core, prefix, { ...options, root: layerRoot, followFinal: false })
          : await resolveOwningLayerOperand(side.core, proof, layerRoot, options);
      } catch (error) {
        options.signal?.throwIfAborted();
        if (isFsError(error, "ENOENT")) throw new FsError("ENOENT", { path: decoder.decode(proof.operand), syscall: "realpath", cause: error });
        throw error;
      }
      let failed = false;
      try {
        options.signal?.throwIfAborted();
        if (!confirmed.ancestors.some(link => link.parent === owner && link.ino === side.ino && sameBytes(link.name, proof.link.name))) fail("EAGAIN");
        if (origin) {
          if (decoder.decode(await side.core.readlink(side.ino, options)) !== origin.target) fail("EAGAIN");
        } else if (!sameBytes(confirmed.canonicalPath.bytes(), proof.canonical)) fail("ENOTSUP");
      } catch (error) { failed = true; throw error; }
      finally { await finishCleanup(confirmed.forget, failed); }
      if (origin) {
        const operand = decoder.decode(proof.operand);
        if (!operand.startsWith(prefix) || operand.length > prefix.length && operand[prefix.length] !== "/") fail("EAGAIN");
        const originalOperand = decoder.decode(origin.source.canonicalPath.bytes()) + operand.slice(prefix.length);
        const original = await resolveOwningLayerOperand(lower, { ...proof, confined: false,
          operand: new TextEncoder().encode(originalOperand) }, lower.root, options);
        let failed = false;
        try {
          const binding = origin.source.ancestors.at(-1)!;
          if (!original.ancestors.some(candidate => candidate.parent === binding.parent && candidate.ino === binding.ino
            && sameBytes(candidate.name, binding.name))) fail("EAGAIN");
          const canonical = movedPath(decoder.decode(original.canonicalPath.bytes()), origin.moves);
          if (!isPathWithin(scope.path, canonical)) fail("ENOTSUP");
          const relative = scope.path === "/" ? canonical : canonical.slice(scope.path.length) || "/";
          if (relative !== decoder.decode(proof.canonical)) fail("ENOTSUP");
        } catch (error) { failed = true; throw error; }
        finally { await finishCleanup(original.forget, failed); }
      }
    },
    async readlink(ino, options = {}) { const side = selected(node(ino)); return side.core.readlink(side.ino, options); },
    async opendir(ino, options = {}) {
      const entry = node(ino), held: Directory = { node: entry, cursor: { ordinal: 0n, phase: 0, offset: 0n, anchor: 0n, distance: 0n, window: 1n }, checkpoints: new Map(), highWater: 0n, generation };
      try {
        if (entry.upper) held.upper = { side: entry.upper, dh: await upper.opendir(entry.upper.ino, options) };
        if (entry.lower && !opaque.has(entry.path)) {
          if ((await lower.getattr(entry.lower.ino, undefined, metadataOptions(options))).type === "directory")
            held.lower = { side: entry.lower, dh: await lower.opendir(entry.lower.ino, options) };
          else if (!entry.upper) fail("ENOTDIR");
        }
      } catch (error) { if (held.upper) await cleanupAfterFailure(() => upper.releasedir(held.upper!.side.ino, held.upper!.dh)); throw error; }
      const dh = {} as FuseDirectoryHandle; directories.set(dh, held); entry.handles++; return dh;
    },
    async readdir(ino, dh, offset, maximum, options = {}) {
      const held = directory(ino, dh);
      if (typeof offset !== "bigint" || offset < 0n || offset >= 2n ** 64n || !Number.isSafeInteger(maximum) || maximum < 0) fail("EINVAL");
      if (held.generation !== generation) fail("EAGAIN");
      for (const layer of [held.upper, held.lower]) if (layer) {
        const page = await layer.side.core.readdir(layer.side.ino, layer.dh, 0n, 0, options);
        if (!Array.isArray(page?.entries) || page.entries.length !== 0 || page.eof !== false) fail("EIO");
      }
      if (held.generation !== generation) fail("EAGAIN");
      if (offset > held.highWater) fail("EINVAL");
      if (!maximum) return { entries: [], eof: false };
      let position: DirectoryCursor = { ordinal: 0n, phase: 0, offset: 0n, anchor: 0n, distance: 0n, window: 1n };
      if (offset) {
        if (held.cursor.ordinal <= offset) position = held.cursor;
        for (const checkpoint of held.checkpoints.values()) {
          if (checkpoint.ordinal <= offset && checkpoint.ordinal > position.ordinal) position = checkpoint;
        }
      }
      const cursor = { ...position };
      while (cursor.ordinal < offset && cursor.phase < 2) await readDirectory(held, cursor, Number(offset - cursor.ordinal > 128n ? 128n : offset - cursor.ordinal), options);
      if (cursor.ordinal !== offset) fail("EAGAIN");
      const start = { ...cursor }, entries = await readDirectory(held, cursor, maximum, options);
      if (held.generation !== generation) fail("EAGAIN");
      // Keep both page boundaries so repeated seeks reuse a bounded set of positions.
      for (const checkpoint of [start, cursor]) {
        if (!checkpoint.ordinal) continue;
        held.checkpoints.delete(checkpoint.ordinal); held.checkpoints.set(checkpoint.ordinal, checkpoint);
        if (held.checkpoints.size > 32) held.checkpoints.delete(held.checkpoints.keys().next().value!);
      }
      held.cursor = cursor; if (cursor.ordinal > held.highWater) held.highWater = cursor.ordinal;
      return { entries, eof: cursor.phase === 2 };
    },
    async fsyncdir(ino, dh, dataOnly, options = {}) {
      directory(ino, dh);
      options.signal?.throwIfAborted();
      if (typeof dataOnly !== "boolean") fail("EINVAL");
      // Overlay whiteouts live in memory even when the upper directory is durable.
      return fail("ENOTSUP");
    },
    async releasedir(ino, dh) {
      const held = directory(ino, dh); directories.delete(dh);
      let failed: unknown;
      for (const layer of [held.upper, held.lower]) if (layer) try { await layer.side.core.releasedir(layer.side.ino, layer.dh); } catch (error) { failed ??= error; }
      held.node.handles--; await retire(held.node); if (failed) throw failed;
    },
    async create(parent, input, options) {
      if (options.writeOperation !== undefined && options.writeOperation !== "write" && options.writeOperation !== "append") fail("EINVAL");
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options = guarded(options);
      if (options.synchronization !== undefined && !upper.fsync) fail("ENOTSUP");
      if (options.writeOperation !== undefined && !upper[options.writeOperation]) fail("ENOTSUP");
      const { bytes, name } = component(input), entry = node(parent);
      const retained = new Set([entry, ...(options.ancestors ?? []).flatMap(binding => [node(binding.parent), node(binding.ino)])]);
      for (const retainedNode of retained) retainedNode.references++;
      try { return await mutate(options, async () => {
        let existing: Node | undefined;
        try { existing = await acquire(entry, bytes, options); } catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
        try {
          await admitSynchronization(existing ?? entry, true, options);
          const lowerCheck = inspectBinding(entry.lower, bytes, existing?.lower);
          if (existing) await core.getattr(existing.ino, undefined, {
            ...metadataOptions(options), ...(options.expected ? { expected: options.expected } : {}),
          });
          const originallyUpper = existing?.upper;
          if (options.expected === null) { if (existing) fail("EEXIST"); }
          else if (options.expected !== undefined && !existing) fail("EAGAIN");
          if (existing && (options.flag === "wx" || options.flag === "ax")) fail("EEXIST");
          const inherited = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          let guard = inherited;
          if (!existing?.upper && entry.lower && lowerVisible(childPath(entry, name))) {
            if (lowerCheck && fuseAtomicInspections.has(upper)) {
              guard = () => { inherited?.(); lowerCheck(); };
            } else if (options.expected !== undefined || options.flag === "wx" || options.flag === "a" && !existing || options.flag === "ax") return fail("ENOTSUP");
            // Ordinary copy-on-write creation is serialized in this view. An
            // external lower remains independently mutable; it cannot provide
            // atomic revision comparison across the two backing stores.
          }
          const controls = { ...options, ...(guard ? { [fuseCommitGuard]: guard } : {}) };
          if (existing) await ensureUpper(existing, controls);
          const side = await ensureUpper(entry, controls);
          if (!upper.create) return fail("ENOTSUP");
          const expected = existing ? originallyUpper ? options.expected && revisions.get(options.expected)?.revision : existing.upper!.copy?.attr.revision : null;
          if (options.expected !== undefined && existing && !expected) return fail("ENOTSUP");
          const created = await upper.create(side.ino, bytes, { ...controls,
            ...(options.expected === undefined ? {} : { expected: expected! }) });
          let target = existing;
          if (!target) {
            target = adoptUpper(entry, bytes, name, created);
          } else { await upper.forget(created.ino, 1); existing = undefined; }
          const fh = keepFile(target, target.upper!, created.fh);
          invalidate(); return { ...describe(target, qualify(target, target.upper!, created.attr)), fh, creation: created.creation,
            ...(created.cleanup ? { cleanup: keepCleanup(target, created.cleanup) } : {}) };
        } finally { if (existing) await forget(existing, 1); }
      }); } finally { for (const retainedNode of retained) await cleanupAfterFailure(() => forget(retainedNode, 1)); }
    },
    async checkLink(sourceParent, sourceInput, targetParent, targetInput, options = {}) {
      options.signal?.throwIfAborted();
      const source = node(sourceParent), target = node(targetParent);
      const sourceName = component(sourceInput), targetName = component(targetInput);
      const retained = new Set([source, target]);
      for (const parent of retained) parent.references++;
      try {
        if (source.boundary !== target.boundary) return fail("EXDEV");
        if ((await attr(source, options)).type !== "directory" || (await attr(target, options)).type !== "directory") return fail("ENOTDIR");
        if (!source.upper || !target.upper || !upper.checkLink) return fail("ENOTSUP");
        const hasEntry = async (side: Side, bytes: Uint8Array): Promise<boolean> => {
          const entry = await maybe(side, bytes, options);
          if (!entry) return false;
          await side.core.forget(entry.ino, 1);
          return true;
        };
        if (source.lower && lowerVisible(childPath(source, sourceName.name))
          && !await hasEntry(source.upper, sourceName.bytes) && await hasEntry(source.lower, sourceName.bytes)) return fail("ENOTSUP");
        if (target.lower && lowerVisible(childPath(target, targetName.name))
          && (!fuseAtomicInspections.has(lower) || !fuseAtomicInspections.has(upper))
          && !await hasEntry(target.upper, targetName.bytes)) return fail("ENOTSUP");
        await upper.checkLink(source.upper.ino, sourceName.bytes, target.upper.ino, targetName.bytes, options);
      } finally {
        for (const parent of retained) await cleanupAfterFailure(() => forget(parent, 1));
      }
    },
    async link(ino, parent, input, options = {}) {
      if (options.backup) return fail("ENOTSUP");
      const source = node(ino), destination = node(parent), { bytes, name } = component(input);
      const retained = new Set([source, destination, ...(options.ancestors ?? []).flatMap(binding => [node(binding.parent), node(binding.ino)])]);
      options = guarded(options);
      if (!upper.link) return fail("ENOTSUP");
      for (const entry of retained) entry.references++;
      try { return await mutate(options, async () => {
        const sourceCheck = !source.upper && inspectBinding(source.parent?.lower, source.name, source.lower);
        const before = await attr(source, options);
        if (before.type === "directory") return fail("EPERM");
        if (before.type !== "file" && before.type !== "symlink") return fail("ENOTSUP");
        if (source.boundary !== destination.boundary) return fail("EXDEV");
        let existing: Node | undefined;
        let copiedOrigin: LinkOrigin | undefined;
        try {
          try { existing = await acquire(destination, bytes, options); }
          catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
          const targetCheck = inspectBinding(destination.lower, bytes, existing?.lower);
          const observed = existing && await core.getattr(existing.ino, undefined, {
            ...metadataOptions(options), ...(options.expected ? { expected: options.expected } : {}),
          }), originallyUpper = existing?.upper;
          if (options.expected === undefined || options.expected === null) {
            if (existing) return fail("EEXIST");
          } else if (!existing) return fail("EAGAIN");
          if (observed?.type === "directory") return fail("EISDIR");
          await access(destination, 3, options);
          const checks: (() => void)[] = [];
          const inherited = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          if (inherited) checks.push(inherited);
          if (!source.upper) {
            if (before.nlink !== undefined && before.nlink > 1n) return fail("ENOTSUP");
            const owner = source.parent, sourceName = decoder.decode(source.name);
            if (!owner?.lower || owner.children.get(sourceName) !== source) return fail("ENOENT");
            if (!sourceCheck || !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
            checks.push(() => {
              if (owner.children.get(sourceName) !== source) fail("EAGAIN");
              sourceCheck();
            });
          }
          if (!originallyUpper && destination.lower && lowerVisible(childPath(destination, name))) {
            if (!targetCheck || !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
            checks.push(targetCheck);
          }
          const guard = () => { for (const check of checks) check(); };
          guard();
          const controls = { ...options, [fuseCommitGuard]: guard };
          const backingSource = await ensureUpper(source, controls), backingParent = await ensureUpper(destination, controls);
          const expected = originallyUpper ? revisions.get(options.expected!)?.revision
            : existing === source ? backingSource.copy?.attr.revision : null;
          if (existing && (originallyUpper || existing === source) && !expected) return fail("ENOTSUP");
          const origin = linkOrigins.get(source);
          if (origin) {
            if (normalizePath(origin.target, destination.path) !== movedPath(origin.canonical, origin.moves)) fail("ENOTSUP");
            copiedOrigin = { ...origin, moves: [...origin.moves], source: await resolveFusePath(lower,
              origin.source.canonicalPath, { ...options, followFinal: false }) };
            if (copiedOrigin.source.ino !== origin.source.ino) fail("EAGAIN");
          }
          const linked = await upper.link!(backingSource.ino, backingParent.ino, bytes, { ...controls, expected: expected! });
          try {
            const result = adoptUpper(destination, bytes, name, linked);
            if (copiedOrigin) {
              linkOrigins.set(result, copiedOrigin); result.references++;
              copiedOrigin = undefined;
            }
            invalidate();
            return describe(result, qualify(result, result.upper!, linked.attr));
          } catch (error) { await cleanupAfterFailure(() => upper.forget(linked.ino, 1)); throw error; }
        } finally {
          if (copiedOrigin) await cleanupAfterFailure(copiedOrigin.source.forget);
          if (existing) await cleanupAfterFailure(() => forget(existing!, 1));
        }
      }); } finally { for (const entry of retained) await cleanupAfterFailure(() => forget(entry, 1)); }
    },
    async createAnonymous(parent, mode, options = {}) {
      if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) return fail("EINVAL");
      if (!upper.createAnonymous) return fail("ENOTSUP");
      const parentNode = node(parent);
      parentNode.references++;
      try { return await mutate(options, async () => {
        if ((await attr(parentNode, options)).type !== "directory") return fail("ENOTDIR");
        await access(parentNode, 3, options);
        const side = await ensureUpper(parentNode, options);
        const created = await upper.createAnonymous!(side.ino, mode, options);
        try { options.signal?.throwIfAborted(); }
        catch (error) {
          await cleanupAfterFailure(() => upper.release(created.ino, created.fh, { discard: true }));
          await cleanupAfterFailure(() => upper.forget(created.ino, 1));
          throw error;
        }
        const entry: Node = { ino: {} as FuseInode, parent: parentNode, path: "", name: new Uint8Array(), upper: { core: upper, ino: created.ino }, references: 1, dependents: new Set(), handles: 0, children: new Map() };
        if (parentNode.boundary) entry.boundary = parentNode.boundary;
        parentNode.dependents.add(entry);
        nodes.set(entry.ino, entry);
        return { ...describe(entry, qualify(entry, entry.upper!, created.attr)), fh: keepFile(entry, entry.upper!, created.fh), creation: created.creation };
      }); } finally { await cleanupAfterFailure(() => forget(parentNode, 1)); }
    },
    publish(parent, input, source, options) { return publishEntry(parent, input, { source }, options); },
    async publishBatch(files, options = {}) {
      if (!upper.publishBatch) return fail("ENOTSUP");
      if (!Array.isArray(files)) return fail("EINVAL");
      options = guarded(options);
      const names = new Map<Node, Set<string>>();
      const targets = Array.from(files, (file: FuseBatchFile) => {
        if (!file) return fail("EINVAL");
        const parent = node(file.parent), { bytes, name } = component(file.name);
        if (file.maxBytes !== undefined && file.maxBytes !== Infinity
          && (!Number.isSafeInteger(file.maxBytes) || file.maxBytes < 0)) return fail("EINVAL");
        // Creating upper ancestors would be a namespace change outside the batch.
        if (!parent.upper) return fail("ENOTSUP");
        const seen = names.get(parent) ?? new Set<string>();
        if (seen.has(name)) return fail("EINVAL");
        seen.add(name); names.set(parent, seen);
        return { file: { ...file, name: bytes }, parent, bytes, name };
      });
      const retained = [...names.keys()], existing: Node[] = [];
      for (const entry of retained) entry.references++;
      try {
        const prepared = await mutate(options, async () => {
          const guards: (() => void)[] = [];
          const inherited = (options as FuseMutationOptions & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          if (inherited) guards.push(inherited);
          const prepared = [];
          for (const { file, parent, bytes, name } of targets) {
            let entry: Node | undefined;
            try { entry = await acquire(parent, bytes, options); existing.push(entry); }
            catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
            const lowerCheck = inspectBinding(parent.lower, bytes, entry?.lower);
            const observed = entry && await core.getattr(entry.ino, undefined, {
              ...metadataOptions(options), ...(file.expected ? { expected: file.expected } : {}),
            });
            if (file.expected === null) { if (entry) fail("EEXIST"); }
            else if (!entry) fail("EAGAIN");
            if (observed && observed.type !== "file") fail("EINVAL");
            const lowerTarget = !entry?.upper, visible = lowerVisible(childPath(parent, name));
            guards.push(() => {
              if (lowerTarget && lowerVisible(childPath(parent, name)) !== visible
                || entry && parent.children.get(name) !== entry) fail("EAGAIN");
            });
            if (lowerTarget && parent.lower && visible) {
              if (!lowerCheck || !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
              guards.push(lowerCheck);
            }
            prepared.push({ ...file, parent: parent.upper!.ino,
              expected: entry?.upper ? revisions.get(file.expected!)!.revision : null,
              maxBytes: Math.min(file.maxBytes ?? Infinity, maxBufferBytes),
            });
          }
          const guard = () => { for (const check of guards) check(); };
          return { files: prepared, controls: { ...options, [fuseCommitGuard]: guard } };
        });
        // Leave the overlay queue free while producers run; the upper transaction
        // rechecks the retained overlay/lower observations at its commit point.
        const acquired = await upper.publishBatch(prepared.files, prepared.controls);
        const entries: FuseEntry[] = [];
        try {
          for (let index = 0; index < acquired.length; index++) {
            const target = targets[index]!, published = acquired[index]!;
            const entry = adoptUpper(target.parent, target.bytes, target.name, published);
            entries.push(describe(entry, qualify(entry, entry.upper!, published.attr)));
          }
          invalidate();
          return entries;
        } catch (error) {
          for (const entry of entries) await cleanupAfterFailure(() => forget(node(entry.ino), 1));
          for (const entry of acquired.slice(entries.length)) await cleanupAfterFailure(() => upper.forget(entry.ino, 1));
          throw error;
        }
      } finally {
        for (const entry of [...existing, ...retained]) await cleanupAfterFailure(() => forget(entry, 1));
      }
    },
    publishSymlink(parent, input, target, options) { return publishEntry(parent, input, { target: new Uint8Array(target) }, options); },
    async mkdir(parent, input, mode, options = {}) {
      const entry = node(parent), { bytes, name } = component(input);
      const retained = new Set([entry, ...(options.ancestors ?? []).flatMap(binding => [node(binding.parent), node(binding.ino)])]);
      options = guarded(options);
      if (options.expected !== undefined && options.expected !== null) return Promise.reject(new FsError("EAGAIN"));
      if (options.materialize && (options.ownCleanup || options.restoreMode !== undefined || options.expected !== undefined)) return Promise.reject(new FsError("ENOTSUP"));
      for (const retainedNode of retained) retainedNode.references++;
      try { return await mutate(options, async () => {
        let existing: Node | undefined;
        try { existing = await acquire(entry, bytes, options); } catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
        if (existing) {
          try {
            const observed = await attr(existing, options);
            if (!options.materialize || observed.type !== "directory") return fail("EEXIST");
            if (observed.implicitDirectory) {
              const side = await ensureUpper(existing, options);
              if ((await upper.getattr(side.ino, undefined, metadataOptions(options))).implicitDirectory) {
                const parentSide = await ensureUpper(entry, options);
                if (!upper.mkdir) return fail("ENOTSUP");
                const materialized = await upper.mkdir(parentSide.ino, bytes, (observed.mode ?? 0o755) & 0o7777, options);
                await upper.forget(materialized.ino, 1);
                if (materialized.ino !== side.ino) return fail("EAGAIN");
              }
              invalidate();
            }
            return describe(existing, await attr(existing, options));
          } catch (error) { await cleanupAfterFailure(() => forget(existing!, 1)); throw error; }
        }
        if (entry.lower && lowerVisible(childPath(entry, name))) {
          const inspection = fuseAtomicInspections.get(lower), lowerParent = entry.lower.ino;
          if (!inspection || !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
          const inherited = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          const guard = () => { inherited?.(); if (inspection.lookup(lowerParent, bytes)) fail("EAGAIN"); };
          guard();
          options = { ...options, [fuseCommitGuard]: guard } as typeof options;
        }
        const side = await ensureUpper(entry, options); if (!upper.mkdir) return fail("ENOTSUP");
        const created = await upper.mkdir(side.ino, bytes, mode, options);
        let result: Node | undefined;
        try {
          const path = childPath(entry, name); if (whiteouts.has(path)) opaque.add(path);
          result = adoptUpper(entry, bytes, name, created); invalidate();
          const described = describe(result, qualify(result, result.upper!, created.attr));
          const restoration = created.modeRestore ? new Set([result, ...retained]) : undefined;
          for (const held of restoration ?? []) held.references++;
          let restoring: Promise<void> | undefined;
          return { ...described,
            ...(created.cleanup ? { cleanup: keepCleanup(result, created.cleanup) } : {}),
            ...(created.modeRestore ? { modeRestore: { restore() {
              return restoring ??= mutate({}, async () => {
                try { await created.modeRestore!.restore(); invalidate(); }
                finally { for (const held of restoration!) await cleanupAfterFailure(() => forget(held, 1)); }
              });
            } } } : {}),
          };
        } catch (error) {
          if (created.modeRestore) await cleanupAfterFailure(() => created.modeRestore!.restore());
          if (created.cleanup) await cleanupAfterFailure(() => created.cleanup!.remove());
          await cleanupAfterFailure(() => result ? forget(result, 1) : upper.forget(created.ino, 1));
          throw error;
        }
      }); } finally { for (const retainedNode of retained) await cleanupAfterFailure(() => forget(retainedNode, 1)); }
    },
    prepareTreeCleanup(parent, input, ino, options = {}) {
      options = guarded(options);
      const parentNode = node(parent), entry = node(ino), { bytes } = component(input);
      if (!upper.prepareTreeCleanup) return Promise.reject(new FsError("ENOTSUP"));
      return mutate(options, async () => {
        const current = await acquire(parentNode, bytes, options);
        try {
          if (current !== entry) fail("EAGAIN");
          if ((await attr(entry, options)).type !== "directory") fail("ENOTDIR");
          const side = await ensureUpper(entry, options), destination = await ensureUpper(parentNode, options);
          const cleanup = await upper.prepareTreeCleanup!(destination.ino, bytes, side.ino, options);
          return keepCleanup(entry, cleanup);
        } finally { await forget(current, 1); }
      });
    },
    async checkTreeCleanup(cleanup, ino) { if (cleanups.get(cleanup) !== node(ino)) fail("EAGAIN"); },
    unlink(parent, input, options = {}) {
      const parentNode = node(parent), { bytes } = component(input);
      options = guarded(options);
      return mutate(options, async () => {
        const entry = await acquire(parentNode, bytes, options);
        try {
          const lowerCheck = !entry.upper && inspectBinding(parentNode.lower, bytes, entry.lower);
          const observed = await core.getattr(entry.ino, undefined, options), receipt = options.expected === undefined ? undefined : revisions.get(options.expected);
          if (observed.type === "directory") fail("EISDIR");
          const backing = !entry.upper && options.returnReceipt
            ? await lower.getattr(entry.lower!.ino, undefined, metadataOptions(options)) : undefined;
          await access(parentNode, 3, options);
          const parentSide = selected(parentNode), parentInspection = fuseAtomicInspections.get(parentSide.core);
          if (options.returnReceipt && !entry.upper && !parentInspection) return fail("ENOTSUP");
          const parentRevision = options.returnReceipt && !entry.upper ? parentInspection!.getattr(parentSide.ino).revision : undefined;
          const observedParent = !entry.upper
            ? await parentSide.core.getattr(parentSide.ino, undefined, metadataOptions(options)) : undefined;
          if (options.returnReceipt && observedParent && !parentRevision) return fail("ENOTSUP");
          const guards: Array<() => void> = [];
          if (options.returnReceipt && observedParent) guards.push(() => { if (parentInspection!.getattr(parentSide.ino).revision !== parentRevision) fail("EAGAIN"); });
          const commitWhiteout = prepareWhiteouts(needsWhiteout(parentNode, bytes, entry.path, guards) ? [entry.path] : [], [entry.path]);
          const guard = () => {
            (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard]?.();
            for (const check of guards) check();
          };
          let remaining: FuseRemovalReceipt | void = undefined;
          if (entry.upper) {
            if (!upper.unlink) return fail("ENOTSUP");
            const controls = {
              ...options, ...(receipt ? { expected: receipt.revision } : {}), [fuseCommitGuard]: guard,
            };
            remaining = await upper.unlink((await ensureUpper(parentNode, options)).ino, entry.name, controls);
          } else if (receipt) {
            if (!lowerCheck) return fail("ENOTSUP");
            lowerCheck();
          }
          if (!entry.upper) guard();
          const parentStat = options.returnReceipt ? remaining?.parent ?? observedParent : undefined;
          commitWhiteout(); invalidate();
          if (observedParent) changedDirectory(parentNode, observedParent);
          if (!entry.upper) {
            const identity = entry.lower!.identity!;
            let changes = lowerChanges.get(identity.domain);
            if (!changes) { changes = new Map(); lowerChanges.set(identity.domain, changes); }
            const previous = changes.get(identity.node);
            // Keep one backing reference per changed inode: aliases and fresh
            // lookups share metadata, and the backing identity cannot be reused.
            if (!previous) entry.references++;
            changes.set(identity.node, { entry: previous?.entry ?? entry,
              version: (previous?.version ?? 0n) + 1n,
              ctimeNs: BigInt(Date.now()) * 1000000n });
          }
          await releaseProvenance(entry);
          if (parentStat) return {
            entry: remaining ? qualify(entry, entry.upper!, remaining.entry)
              : qualify(entry, entry.lower!, backing!, observed.nlink === undefined ? undefined : observed.nlink > 0n ? observed.nlink - 1n : 0n),
            parent: qualify(parentNode, parentSide, parentStat),
          };
        } finally { await forget(entry, 1); }
      });
    },
    rmdir(parent, input, options = {}) {
      const parentNode = node(parent), { bytes } = component(input);
      options = guarded(options);
      return mutate(options, async () => {
        const entry = await acquire(parentNode, bytes, options);
        try {
          const lowInspection = entry.lower && fuseAtomicInspections.get(lower);
          const lowRevision = entry.lower && lowInspection?.getattr(entry.lower.ino).revision;
          const lowerCheck = !entry.upper && inspectBinding(parentNode.lower, bytes, entry.lower);
          const observed = await core.getattr(entry.ino, undefined, options), receipt = options.expected === undefined ? undefined : revisions.get(options.expected);
          if (observed.type !== "directory") fail("ENOTDIR");
          const low = entry.lower && await lower.getattr(entry.lower.ino, undefined, metadataOptions(options));
          const highInspection = entry.upper && fuseAtomicInspections.get(upper);
          const visibleLower = low?.type === "directory" && lowerChildrenVisible(entry);
          if ((!entry.upper || highInspection?.hasChildren) && (!visibleLower || lowInspection?.hasChildren)) {
            // Inspect stored names without opening the child. Parent authority
            // and the backing commit guards still authorize the removal.
            if (entry.upper && highInspection!.hasChildren!(entry.upper.ino, () => true)
              || visibleLower && lowInspection!.hasChildren!(entry.lower!.ino, name => !whiteouts.has(childPath(entry, name))))
              fail("ENOTEMPTY");
          } else {
            // Opaque backends can only prove emptiness through ordinary reads.
            try {
              const dh = await core.opendir(entry.ino, options);
              try { if ((await core.readdir(entry.ino, dh, 0n, 128, options)).entries.length) fail("ENOTEMPTY"); }
              finally { await core.releasedir(entry.ino, dh); }
            } catch (error) { if (isFsError(error, "EACCES")) fail("ENOTSUP"); throw error; }
          }
          await access(parentNode, 3, options);
          const upperParent = entry.upper ? await ensureUpper(parentNode, options) : parentNode.upper;
          if ((await upper.getattr(upperParent?.ino ?? upper.root, undefined, metadataOptions(options))).snapshotRmdir)
            return fail("ENOTSUP");
          // Ordinary lower-only removal publishes a local whiteout without mutating lower.
          if (low && (entry.upper || receipt) && (!lowRevision || !lowInspection || !entry.upper && !lowerCheck)) return fail("ENOTSUP");
          const guards: Array<() => void> = [];
          const guard = () => {
            (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard]?.();
            if (lowInspection && lowInspection.getattr(entry.lower!.ino).revision !== lowRevision) fail("EAGAIN");
            if (lowerCheck) lowerCheck();
            for (const check of guards) check();
          };
          const parentSide = selected(parentNode), parentInspection = fuseAtomicInspections.get(parentSide.core);
          if (options.returnReceipt && !entry.upper && !parentInspection) return fail("ENOTSUP");
          const parentRevision = options.returnReceipt && !entry.upper ? parentInspection!.getattr(parentSide.ino).revision : undefined;
          const observedParent = !entry.upper
            ? await parentSide.core.getattr(parentSide.ino, undefined, metadataOptions(options)) : undefined;
          if (options.returnReceipt && observedParent && !parentRevision) return fail("ENOTSUP");
          if (options.returnReceipt && observedParent) guards.push(() => { if (parentInspection!.getattr(parentSide.ino).revision !== parentRevision) fail("EAGAIN"); });
          const commitWhiteout = prepareWhiteouts(needsWhiteout(parentNode, bytes, entry.path, guards) ? [entry.path] : [], [entry.path], true);
          let remaining: FuseRemovalReceipt | void = undefined;
          if (entry.upper) {
            if (!upper.rmdir || low && !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
            const controls = {
              ...options, expected: receipt?.revision ?? revisions.get(observed.revision!)!.revision, [fuseCommitGuard]: guard,
            };
            remaining = await upper.rmdir(upperParent!.ino, entry.name, controls);
          } else guard();
          const parentStat = options.returnReceipt ? remaining?.parent ?? observedParent : undefined;
          commitWhiteout(); opaque.delete(entry.path); invalidate();
          entry.removedDirectory = true;
          if (observedParent) changedDirectory(parentNode, observedParent);
          await releaseProvenance(entry);
          if (parentStat) return {
            entry: remaining ? qualify(entry, entry.upper!, remaining.entry) : { ...observed, nlink: 0n },
            parent: qualify(parentNode, parentSide, parentStat),
          };
        } finally { await forget(entry, 1); }
      });
    },
    async removeRecursive(parent, input, options = {}) {
      options.signal?.throwIfAborted();
      if (options.expected !== undefined || options.returnReceipt) fail("ENOTSUP");
      options = guarded(options);
      const entry = await acquire(node(parent), input, options);
      let failed = false;
      try {
        try { await core.rmdir!(parent, input, options); return; }
        catch (error) { options.signal?.throwIfAborted(); if (!isFsError(error, "ENOTEMPTY")) throw error; }
        // Upper deletion invalidates or shifts its cookies. Drain it from zero,
        // closing each handle before mutating that backing directory.
        while (entry.upper) {
          options.signal?.throwIfAborted();
          const side = entry.upper, dh = await upper.opendir(side.ino, options);
          let page, readFailed = false;
          try {
            page = await upper.readdir(side.ino, dh, 0n, 64, options);
            if (!Array.isArray(page.entries) || typeof page.eof !== "boolean"
              || page.entries.length > 64 || !page.entries.length && !page.eof) fail("EIO");
          } catch (error) { readFailed = true; throw error; }
          finally { await finishCleanup(() => upper.releasedir(side.ino, dh), readFailed); }
          if (!page.entries.length) break;
          for (const child of page.entries)
            await removeFuseEntry(core, entry.ino, child.name, { ...options, recursive: true, force: true });
        }
        // Whiteouts leave the lower directory unchanged. Keep its own live
        // handle and cookies while filtering names through current visibility.
        const dh = await core.opendir(entry.ino, options);
        let readFailed = false;
        try {
          const held = directory(entry.ino, dh);
          const cursor: DirectoryCursor = { ordinal: 0n, phase: 1, offset: 0n, anchor: 0n, distance: 0n, window: 1n };
          while (cursor.phase < 2) {
            options.signal?.throwIfAborted();
            const children = await readDirectory(held, cursor, 64, options);
            for (const child of children)
              await removeFuseEntry(core, entry.ino, child.name, { ...options, recursive: true, force: true });
          }
        } catch (error) { readFailed = true; throw error; }
        finally { await finishCleanup(() => core.releasedir(entry.ino, dh), readFailed); }
        // Reopen and inspect both layers: a concurrent new child must never be
        // hidden by publishing the directory's whiteout.
        await core.rmdir!(parent, input, options);
      } catch (error) { failed = true; throw error; }
      finally { await finishCleanup(() => forget(entry, 1), failed); }
    },
    rename(parent, input, destination, newInput, options = {}) {
      options = guarded(options);
      const origin = node(parent), target = node(destination), { bytes, name } = component(newInput), sourceName = component(input).bytes;
      return mutate(options, async () => {
        const entry = await acquire(origin, sourceName, options);
        let replaced: Node | undefined;
        const guards: Array<() => void> = [], retained: Node[] = [], copies: Array<{ entry: Node; side: Side }> = [];
        let committed = false;
        try {
          const before = entry.path, after = childPath(target, name);
          if (before === after) { if (options.noReplace) fail("EEXIST"); return; }
          if ((await attr(entry, options)).type === "directory" && isPathWithin(before, after)) fail("EINVAL");
          try { replaced = await acquire(target, bytes, options); } catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
          if (replaced && options.noReplace) fail("EEXIST");
          const targetCheck = inspectBinding(target.lower, bytes, replaced?.lower);
          if (target.lower && lowerVisible(after)
            && (!replaced?.upper || replaced.lower && (await attr(replaced, options)).type === "directory")) {
            if (!targetCheck || !fuseAtomicInspections.has(upper)) fail("ENOTSUP");
            guards.push(targetCheck!);
          }
          if (replaced) {
            const sourceType = (await attr(entry, options)).type, targetType = (await attr(replaced, options)).type;
            if (sourceType === "directory" && targetType !== "directory") fail("ENOTDIR");
            if (sourceType !== "directory" && targetType === "directory") fail("EISDIR");
            if (targetType === "directory") {
              const dh = await core.opendir(replaced.ino, options);
              try { if ((await core.readdir(replaced.ino, dh, 0n, 1, options)).entries.length) fail("ENOTEMPTY"); }
              finally { await core.releasedir(replaced.ino, dh); }
            }
          }
          const directory = (await attr(entry, options)).type === "directory";
          const sourceWhiteout = needsWhiteout(origin, sourceName, before, guards);
          const targetWhiteout = needsWhiteout(target, bytes, after, guards);
          // The materialized tree must stay opaque even when only retained
          // descendants have lower bindings and their markers are reclaimed.
          const commitWhiteouts = prepareWhiteouts([...(sourceWhiteout ? [before] : []), ...(targetWhiteout || directory ? [after] : [])], [before, after], directory);
          await materialize(entry, options, guards, retained, copies);
          const movedOrigins: Array<{ origin: LinkOrigin; moves: LinkOrigin["moves"] }> = [];
          // Copied links retain their ancestors through dependents. Inspect only
          // the moved subtree, even when unrelated links retain lower proofs.
          const links = [entry];
          while (links.length) {
            const link = links.pop()!;
            for (const child of link.dependents) links.push(child);
            const origin = linkOrigins.get(link);
            if (!origin) continue;
            const destination = after + link.path.slice(before.length);
            // Renaming a link cannot move a resolved target. Keep directory
            // moves even when only a suffix of the followed operand needs them.
            const moves = directory && !origin.target.startsWith("/")
              ? appendRelocation(origin.moves, before, after) : origin.moves;
            if (normalizePath(origin.target, dirname(destination)) !== movedPath(origin.canonical, moves)) fail("ENOTSUP");
            movedOrigins.push({ origin, moves });
          }
          const sourceParent = await ensureUpper(origin, options), destinationParent = await ensureUpper(target, options);
          if (!upper.rename) return fail("ENOTSUP");
          const inherited = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          const guard = () => { inherited?.(); for (const check of guards) check(); };
          guard();
          const controls = { ...options, [fuseCommitGuard]: guard };
          await upper.rename(sourceParent.ino, entry.name, destinationParent.ino, bytes, controls);
          committed = true;
          if (replaced && directory) replaced.removedDirectory = true;
          for (const { origin, moves } of movedOrigins) origin.moves = moves;
          commitWhiteouts();
          if (whiteouts.has(after) && directory) opaque.add(after);
          origin.children.delete(decoder.decode(entry.name)); origin.dependents.delete(entry);
          entry.parent = target; entry.name = bytes; target.children.set(name, entry); target.dependents.add(entry);
          const pending = [entry];
          while (pending.length) {
            const moved = pending.pop()!;
            // Anonymous files retain their parent but have no namespace path.
            if (moved.path) moved.path = after + moved.path.slice(before.length);
            for (const child of moved.dependents) pending.push(child);
          }
          invalidate();
          if (replaced) await releaseProvenance(replaced);
          await retire(origin);
        } finally {
          for (const { entry: copied, side } of copies.reverse()) {
            await cleanupAfterFailure(async () => {
              if (committed) await side.copy?.cleanup?.close();
              else {
                try {
                  if (side.copy?.attr.type === "directory") {
                    try {
                      const check = inspectBinding(copied.parent!.upper, copied.name, side);
                      if (!check || !upper.rmdir) fail("ENOTSUP");
                      await upper.rmdir!(copied.parent!.upper!.ino, copied.name, { [fuseCommitGuard]: check } as FsOptions);
                    } finally { await side.copy.cleanup?.close(); }
                  } else if (side.copy?.cleanup) await side.copy.cleanup.remove();
                  else if (side.copy?.attr.type === "symlink" && side.copy.attr.revision && upper.unlink)
                    await upper.unlink(copied.parent!.upper!.ino, copied.name, { expected: side.copy.attr.revision });
                  else return fail("ENOTSUP");
                } catch (error) { if (isFsError(error, "EAGAIN") || isFsError(error, "ENOTEMPTY")) return; throw error; }
                await releaseProvenance(copied);
                if (copied.upper === side) delete copied.upper;
                await upper.forget(side.ino, 1);
              }
            });
          }
          for (const held of retained.reverse()) await cleanupAfterFailure(() => forget(held, 1));
          if (replaced) await forget(replaced, 1);
          await forget(entry, 1);
        }
      });
    },
    async symlink(parent, input, target, options = {}) {
      const parentNode = node(parent), { bytes, name } = component(input), ownedTarget = new Uint8Array(target);
      const retained = new Set([parentNode, ...(options.ancestors ?? []).flatMap(binding => [node(binding.parent), node(binding.ino)])]);
      options = guarded(options);
      for (const retainedNode of retained) retainedNode.references++;
      try { return await mutate(options, async () => {
        try { const existing = await acquire(parentNode, bytes, options); await forget(existing, 1); return fail("EEXIST"); }
        catch (error) { if (!isFsError(error, "ENOENT")) throw error; }
        if (parentNode.lower && lowerVisible(childPath(parentNode, name))) {
          const inspection = fuseAtomicInspections.get(lower), lowerParent = parentNode.lower.ino;
          if (!inspection || !fuseAtomicInspections.has(upper)) return fail("ENOTSUP");
          const inherited = (options as typeof options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
          const guard = () => { inherited?.(); if (inspection.lookup(lowerParent, bytes)) fail("EAGAIN"); };
          guard();
          options = { ...options, [fuseCommitGuard]: guard } as typeof options;
        }
        if (!upper.symlink) return fail("ENOTSUP");
        const side = await ensureUpper(parentNode, options);
        const created = await upper.symlink(side.ino, bytes, ownedTarget, options);
        const entry = adoptUpper(parentNode, bytes, name, created); invalidate(); return describe(entry, qualify(entry, entry.upper!, created.attr));
      }); } finally { for (const retainedNode of retained) await cleanupAfterFailure(() => forget(retainedNode, 1)); }
    },
  };
  if (!upper.publishBatch) delete core.publishBatch;
  if (!upper.readAll && !lower.readAll) delete core.readAll;
  registerFuseIdentity(core, (ino, options: FuseIdentityOptions) => {
    const side = selected(node(ino));
    options[fuseGetattrBacking]?.set(core, side);
    return resolveFuseIdentity(side.core, side.ino, options);
  });
  registerFuseCensus(core, (inodes, limits, controls, admission) => {
    controls.signal?.throwIfAborted();
    // A lower tree containing only directories already present in upper adds
    // no names or bytes to its census. Prove this afresh on every admission.
    if (mutating || [...files.values()].some(held => held.side !== selected(held.node))) return undefined;
    const low = fuseQuotaCensuses.get(lower)?.([], limits, controls);
    if (!low || low.charge) return undefined;
    const mapped = new Map<FuseInode, FuseInode>();
    const backingInodes = new Set<FuseInode>();
    for (const ino of inodes) {
      const side = selected(node(ino));
      if (side.core !== upper || backingInodes.has(side.ino)) return undefined;
      backingInodes.add(side.ino);
      mapped.set(ino, side.ino);
    }
    const current = fuseQuotaCensuses.get(upper)?.([...mapped.values()], limits, controls,
      admission && { ...admission, target: mapped.get(admission.target)!,
        metadata: new Map([...admission.metadata].map(([ino, count]) => [mapped.get(ino)!, count])) });
    if (!current || current.charge) return undefined;
    if (low.names) {
      if (!low.directories || !current.directories) return undefined;
      const pending = [{ low: low.directories, up: current.directories }];
      let directories = 0;
      while (pending.length) {
        const { low, up } = pending.pop()!;
        for (const [name, children] of low) {
          const matching = up.get(name);
          if (!matching) return undefined;
          directories++;
          pending.push({ low: children, up: matching });
        }
      }
      if (directories !== low.names) return undefined;
    }
    // Overlay tokens identify paths, whereas memory tokens identify hardlinks.
    // Each visible alias contributes a comparison dispatch, plus an identity
    // resolution when retained orphans require grouping.
    return { ...current, operations: current.operations + current.overlayPages - current.pages
        + (admission && !admission.directory ? current.aliases : 0)
        + (current.orphans ? current.aliases : 0),
      pages: current.overlayPages,
      entries: new Map([...mapped].map(([ino, backing]) => [ino, current.entries.get(backing)!])) };
  });
  const scoped = scopeFuseFileSystem(core, () => {}, new AbortController().signal), destroy = scoped.destroy;
  let destruction: Promise<void> | undefined;
  scoped.destroy = () => destruction ??= destroy().then(() => { if (cleanupFailure) throw cleanupFailure; });
  return scoped;
}
