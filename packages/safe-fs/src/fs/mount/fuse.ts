import { copyFuseStat } from "../fuse-stat.js";
import { validateSearchCandidates, validateSearchQuery } from "../fuse-search.js";
import { registerFuseIdentity, resolveFuseIdentity, compareFuseInodes } from "../fuse-identity.js";
import { fuseAtomicInspections, fuseCommitGuard, fuseQuotaCensus, fuseQuotaCensuses, registerFuseCensus } from "../fuse-atomic.js";
import { FsError, isFsError, toFsError } from "../../contracts/errors.js";
import { composeAbortSignals } from "../../contracts/abort.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import type { FuseBatchFile, FuseDirectoryEntry, FuseDirectoryHandle, FuseDirectoryPage, FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode, FuseModeRestore, FusePublicationBackup, FuseMutationOptions, FuseStat, FuseReleaseOptions } from "../../contracts/fuse.js";
import { BytePath, fileOffset, type ExactFileStat } from "../../contracts/object.js";

interface Mount {
  readonly path: string;
  readonly core: FuseFileSystem;
  readonly readOnly: boolean;
}
interface Route {
  readonly name: Uint8Array;
  readonly children: Map<string, Route>;
  mount?: Mount;
  next?: Route;
}
interface Node {
  readonly token: FuseInode;
  readonly type: ExactFileStat["type"];
  readonly mount: Mount;
  readonly backing?: FuseInode;
  readonly route?: Route;
  boundary: Node;
  dependents: number;
  references: number;
  backingReferences: number;
  boundaryDirectory?: FuseDirectoryHandle;
  opens: number;
  closing: number;
  readonly pending: Set<Promise<void>>;
}
interface Handle {
  readonly node: Node;
  readonly backing: FuseFileHandle;
  readonly pending: Set<Promise<void>>;
}
interface Position {
  readonly ordinal: bigint;
  readonly synthetic: Route | undefined;
  readonly backing: bigint;
  readonly anchor: bigint;
  readonly power: bigint;
  readonly distance: bigint;
}
interface Directory {
  readonly node: Node;
  readonly backing?: FuseDirectoryHandle;
  readonly checkpoints: Map<bigint, Position>;
  last: Position;
  highWater: bigint;
  readonly pending: Set<Promise<void>>;
  queue: Promise<void>;
}
const U64_MAX = 0xffffffffffffffffn;
const virtualStat: ExactFileStat = Object.freeze({ type: "directory", size: 0n, mode: 0o40555, nlink: 2n, uid: 0, gid: 0,
  atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n });
function fail(code: "EBADF" | "EINVAL" | "ENOTSUP" | "ENOTDIR" | "ENOENT" | "EISDIR" | "EROFS" | "ENOSPC" | "EIO" | "EACCES" | "EAGAIN"): never {
  throw new FsError(code);
}
function key(name: Uint8Array): string { let value = ""; for (const byte of name) value += String.fromCharCode(byte); return value; }
function component(input: Uint8Array, backend = false): Uint8Array {
  if (!(input instanceof Uint8Array) || !input.length || input.includes(0) || input.includes(47)
    || input[0] === 46 && (input.length === 1 || input.length === 2 && input[1] === 46)) fail(backend ? "EIO" : "EINVAL");
  return new Uint8Array(input);
}
function cookie(value: bigint): void {
  if (typeof value !== "bigint" || value < 0n || value > U64_MAX) fail("EINVAL");
}

/** Mount views borrow backing cores and retain only their own acquisitions. */
export function createMountFuseFileSystem(inputs: readonly Mount[]): FuseFileSystem {
  const mountError = (error: unknown, mount: Mount, options: FsOptions): unknown => {
    if (mount.path === "/" || !isFsError(error) || options.signal?.aborted && error === options.signal.reason) return error;
    const path = error.path?.startsWith("/") ? mount.path + (error.path === "/" ? "" : error.path) : undefined;
    const dest = error.dest?.startsWith("/") ? mount.path + (error.dest === "/" ? "" : error.dest) : undefined;
    if (path === undefined && dest === undefined) return error;
    const mapped = toFsError(error, { ...(path === undefined ? {} : { path }), ...(dest === undefined ? {} : { dest }) });
    const original = new FsError(error.code, {
      ...(error.syscall === undefined ? {} : { syscall: error.syscall }),
      ...(error.path === undefined ? {} : { path: error.path }),
      ...(error.dest === undefined ? {} : { dest: error.dest }),
    });
    if (error.message !== original.message) mapped.message = error.message;
    return mapped;
  };
  const dispatch = async <Args extends unknown[], Value>(mount: Mount, method: (...args: Args) => Promise<Value>, options: FsOptions, ...args: Args): Promise<Value> => {
    options.signal?.throwIfAborted();
    try { return await Reflect.apply(method, mount.core, args) as Value; }
    catch (error) { throw mountError(error, mount, options); }
  };
  const dispatchMutation = async <Args extends unknown[], Value>(mount: Mount, method: (...args: Args) => Promise<Value>, options: FsOptions, ...args: Args): Promise<Value> => {
    options.signal?.throwIfAborted();
    const cancellation = options.signal ? composeAbortSignals([options.signal, destructionAbort.signal]) : undefined;
    const signal = cancellation?.signal ?? destructionAbort.signal;
    try {
      signal.throwIfAborted();
      // Every dispatched mutation receives its controls last. Preserve
      // translated guards while adding cancellation owned by this mount view.
      const controls = { ...args.at(-1) as FsOptions, signal };
      return await Reflect.apply(method, mount.core, [...args.slice(0, -1), controls]) as Value;
    } catch (error) { throw mountError(error, mount, { signal }); }
    finally { cancellation?.dispose(); }
  };
  const tree: Route = { name: new Uint8Array(), children: new Map() };
  const mounts = inputs.map(input => ({ ...input }));
  const mountRoutes = new Map<Mount, Route>(), lastChildren = new Map<Route, Route>();
  const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const mount of mounts) {
    if (typeof mount.path !== "string" || !mount.path.startsWith("/") || mount.path !== "/" && mount.path.endsWith("/")) fail("EINVAL");
    const core = mount.core;
    for (const method of ["lookup", "forget", "access", "getattr", "open", "read", "release", "readlink", "opendir", "readdir", "releasedir", "destroy"] as const) {
      if (!core || typeof core[method] !== "function") fail("ENOTSUP");
    }
    let route = tree;
    for (const part of mount.path === "/" ? [] : mount.path.slice(1).split("/")) {
      const bytes = component(encoder.encode(part));
      if (decoder.decode(bytes) !== part) fail("EINVAL");
      const name = key(bytes);
      let child = route.children.get(name);
      if (!child) {
        child = { name: bytes, children: new Map() };
        const previous = lastChildren.get(route);
        if (previous) previous.next = child;
        lastChildren.set(route, child); route.children.set(name, child);
      }
      route = child;
    }
    if (route.mount) fail("EINVAL");
    route.mount = mount;
    mountRoutes.set(mount, route);
  }
  if (!tree.mount) fail("EINVAL");
  // Mount boundaries are immutable anchors. Other route ancestors need guards
  // spanning backing cores, which this admission cannot promise for synthetic routes.
  const conditionalRemovalMounts = new Set(mounts.filter(mount => {
    let route = tree;
    for (const part of mount.path === "/" ? [] : mount.path.slice(1).split("/")) {
      route = route.children.get(key(encoder.encode(part)))!;
      if (!route.mount) return false;
    }
    return !mount.readOnly;
  }));
  const nodes = new Map<FuseInode, Node>();
  const identities = new Map<Mount, Map<FuseInode, Map<Route | undefined, Map<Node | "self", Node>>>>();
  const synthetic = new Map<Route, Map<Node | "self", Node>>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, Directory>();
  const active = new Set<Promise<void>>();
  const retirements = new Set<Promise<void>>();
  const mountRoots = new Map<Mount, Node>();
  const destructionAbort = new AbortController();
  let closed = false;
  let destruction: Promise<void> | undefined;
  let cleanupFailure: { reason: unknown } | undefined;
  const modeRestores = new Set<FuseModeRestore>();
  const ownModeRestore = (backing: FuseModeRestore): FuseModeRestore => {
    let restoring: Promise<void> | undefined;
    const owned: FuseModeRestore = { restore() {
      return restoring ??= Promise.resolve().then(() => backing.restore()).finally(() => { modeRestores.delete(owned); });
    } };
    modeRestores.add(owned);
    return owned;
  };

  const cleanAcquired = async (action: () => Promise<void>, primary: unknown): Promise<void> => {
    try { await action(); } catch (reason) { if (reason !== primary) cleanupFailure ??= { reason }; }
  };
  const allocate = (mount: Mount, type: ExactFileStat["type"], backing?: FuseInode, route?: Route, boundary?: Node): Node => {
    const node = { token: Object.freeze({}) as FuseInode, type, mount,
      ...(backing === undefined ? {} : { backing }), ...(route === undefined ? {} : { route }),
      dependents: 0, references: 0, backingReferences: 0, opens: 0, closing: 0, pending: new Set<Promise<void>>() } as Node;
    node.boundary = boundary ?? node;
    if (node.boundary !== node) node.boundary.dependents++;
    nodes.set(node.token, node);
    if (backing === undefined) {
      let domains = synthetic.get(route!);
      if (!domains) { domains = new Map(); synthetic.set(route!, domains); }
      domains.set(boundary ?? "self", node);
    } else {
      let namespace = identities.get(mount);
      if (!namespace) { namespace = new Map(); identities.set(mount, namespace); }
      let variants = namespace.get(backing);
      if (!variants) { variants = new Map(); namespace.set(backing, variants); }
      let domains = variants.get(route);
      if (!domains) { domains = new Map(); variants.set(route, domains); }
      domains.set(boundary ?? "self", node);
    }
    return node;
  };
  for (const mount of mounts) mountRoots.set(mount, allocate(mount, "directory", mount.core.root, mountRoutes.get(mount)));
  const root = mountRoots.get(tree.mount)!;
  const retire = (node: Node): void => {
    if (mountRoots.get(node.mount) === node || node.references || node.opens || node.closing || node.pending.size || node.dependents || !nodes.has(node.token)) return;
    nodes.delete(node.token);
    const domain = node.boundary === node ? "self" : node.boundary;
    if (node.backing === undefined) {
      const domains = synthetic.get(node.route!)!;
      domains.delete(domain);
      if (!domains.size) synthetic.delete(node.route!);
    } else {
      const namespace = identities.get(node.mount)!, variants = namespace.get(node.backing)!, domains = variants.get(node.route)!;
      domains.delete(domain);
      if (!domains.size) variants.delete(node.route);
      if (!variants.size) namespace.delete(node.backing);
      if (!namespace.size) identities.delete(node.mount);
    }
    const deferred = node.backingReferences, boundaryDirectory = node.boundaryDirectory;
    node.backingReferences = 0; delete node.boundaryDirectory;
    const unpinBoundary = (): void => {
      if (node.boundary !== node) { node.boundary.dependents--; retire(node.boundary); }
    };
    if (deferred || boundaryDirectory !== undefined) {
      const retiring = Promise.resolve().then(async () => {
        const results = await Promise.allSettled([
          ...(deferred ? [Promise.resolve().then(() => node.mount.core.forget(node.backing!, deferred))] : []),
          ...(boundaryDirectory === undefined ? [] : [Promise.resolve().then(() => node.mount.core.releasedir(node.backing!, boundaryDirectory))]),
        ]);
        const failure = results.find(result => result.status === "rejected");
        if (failure?.status === "rejected") cleanupFailure ??= { reason: failure.reason };
      }).finally(() => { unpinBoundary(); retirements.delete(retiring); });
      retirements.add(retiring);
    } else unpinBoundary();
  };
  const inode = (ino: FuseInode): Node => {
    const node = nodes.get(ino);
    if (!node || mountRoots.get(node.mount) !== node && !node.references && !node.opens && !node.dependents) fail("EBADF");
    return node;
  };
  const invoke = async <Value>(action: () => Promise<Value>, node?: Node, held?: Handle | Directory): Promise<Value> => {
    if (closed) fail("EBADF");
    let settled!: () => void;
    const marker = new Promise<void>(resolve => { settled = resolve; });
    active.add(marker); node?.pending.add(marker); held?.pending.add(marker);
    try { return await action(); }
    finally {
      active.delete(marker); node?.pending.delete(marker); held?.pending.delete(marker); settled();
      if (node) retire(node);
    }
  };
  const mountStat = (mount: Mount, route: Route | undefined, source: FuseStat): FuseStat => {
    const stat = copyFuseStat(source);
    return {
      ...stat,
      conditionalRemoval: stat.conditionalRemoval === true && conditionalRemovalMounts.has(mount),
      treeRemoval: stat.treeRemoval === true && !mount.readOnly && !route,
      recursiveRemoval: stat.recursiveRemoval === true && !mount.readOnly && !route,
      ...(!mount.core.publish ? { atomicPublication: false } : {}),
      ...(mount.readOnly ? { snapshotRmdir: false, treeCleanup: false, anonymousFiles: false, atomicPublication: false, preserveIdentityPublication: false } : {}),
    };
  };
  const publish = (mount: Mount, backing: FuseInode | undefined, route: Route | undefined, attr: FuseStat, acquired: boolean, boundary: Node | "self" = mountRoots.get(mount)!): FuseEntry => {
    const snapshot = mountStat(mount, route, attr);
    const domain = boundary === "self" || boundary.boundary === boundary && boundary.mount === mount
      && boundary.backing === backing && boundary.route === route ? "self" : boundary;
    const existing = (backing === undefined ? synthetic.get(route!) : identities.get(mount)?.get(backing)?.get(route))?.get(domain);
    const node = existing ?? allocate(mount, snapshot.type, backing, route, domain === "self" ? undefined : domain);
    if (node.references === Number.MAX_SAFE_INTEGER || acquired && node.backingReferences === Number.MAX_SAFE_INTEGER) fail("ENOSPC");
    node.references++; if (acquired) node.backingReferences++;
    return { ino: node.token, attr: snapshot, boundary: node.boundary.token };
  };
  const boundaryOf = (parent: Node, entry: FuseEntry): Node | "self" => {
    if (entry.boundary === undefined) return parent.boundary;
    if (entry.boundary === parent.mount.core.root) return mountRoots.get(parent.mount)!;
    if (entry.boundary === entry.ino) {
      if (entry.attr.type !== "directory") fail("ENOTSUP");
      return "self";
    }
    if (entry.boundary === parent.boundary.backing) return parent.boundary;
    if (entry.boundary === parent.backing) return parent;
    fail("ENOTSUP");
  };
  const forget = async (node: Node, count: number): Promise<void> => {
    if (!Number.isSafeInteger(count) || count < 0 || count > node.references) fail("EINVAL");
    if (!count) return;
    node.references -= count;
    // An admitted backing call may itself forget this inode. Keep its authority
    // until retirement instead of waiting for the call that is awaiting us.
    const pinned = node.dependents > 0 || node.pending.size > 0 || node.type !== "directory" && (node.opens > 0 || node.closing > 0);
    let settle!: () => void;
    const marker = new Promise<void>(resolve => { settle = resolve; });
    node.pending.add(marker);
    try {
      const forwarded = Math.min(count, Math.max(0, node.backingReferences - (pinned ? 1 : 0)));
      node.backingReferences -= forwarded;
      if (forwarded) await node.mount.core.forget(node.backing!, forwarded);
    }
    finally { node.pending.delete(marker); settle(); retire(node); }
  };
  const file = (ino: FuseInode, fh: FuseFileHandle): Handle => {
    const held = handles.get(fh);
    if (!held || held.node.token !== ino) fail("EBADF");
    return held;
  };
  const directory = (ino: FuseInode, dh: FuseDirectoryHandle): Directory => {
    const held = directories.get(dh);
    if (!held || held.node.token !== ino) fail("EBADF");
    return held;
  };
  const closeHandle = async (held: Handle | Directory, close: () => Promise<void>): Promise<void> => {
    const node = held.node;
    node.opens--; node.closing++;
    const finish = async (): Promise<void> => {
      try { await close(); }
      finally { node.closing--; retire(node); }
    };
    if (!held.pending.size) return finish();
    // Reentrant reads may close their own handle. Revoke it immediately, then
    // drain only its admitted operations; unrelated handles must stay bounded.
    const retiring = Promise.allSettled([...held.pending]).then(finish)
      .catch(reason => { cleanupFailure ??= { reason }; })
      .finally(() => { retirements.delete(retiring); });
    retirements.add(retiring);
  };
  const release = async (fh: FuseFileHandle, held: Handle, options?: FuseReleaseOptions): Promise<void> => {
    handles.delete(fh);
    const node = held.node;
    return closeHandle(held, () => node.mount.core.release(node.backing!, held.backing, options));
  };
  const releasedir = async (dh: FuseDirectoryHandle, held: Directory): Promise<void> => {
    directories.delete(dh);
    const node = held.node;
    return closeHandle(held, async () => {
      try {
        if (held.backing !== undefined) {
          // One retained handle is enough to keep a boundary or admitted inode
          // operation alive after public references have been revoked.
          if (mountRoots.get(node.mount) !== node && (node.dependents || node.pending.size) && !node.backingReferences && !node.opens && node.boundaryDirectory === undefined) {
            node.boundaryDirectory = held.backing;
          } else await node.mount.core.releasedir(node.backing!, held.backing);
        }
      } finally { held.checkpoints.clear(); }
    });
  };
  const origin = (node: Node): Position => ({ ordinal: 0n, synthetic: node.route?.children.values().next().value,
    backing: 0n, anchor: 0n, power: 1n, distance: 0n });
  const remember = (held: Directory, position: Position): void => {
    if (!position.ordinal) return;
    held.checkpoints.delete(position.ordinal); held.checkpoints.set(position.ordinal, position);
    if (held.checkpoints.size > 32) held.checkpoints.delete(held.checkpoints.keys().next().value!);
  };
  const backingPage = async (held: Directory, position: Position, maximum: number, options: FsOptions): Promise<FuseDirectoryPage> => {
    options.signal?.throwIfAborted();
    const page = await dispatch(held.node.mount, held.node.mount.core.readdir!, options, held.node.backing!, held.backing!, position.backing, maximum, options);
    options.signal?.throwIfAborted();
    if (!page || !Array.isArray(page.entries) || page.entries.length > maximum || typeof page.eof !== "boolean" || (maximum === 0 ? page.eof : !page.entries.length && !page.eof)) fail("EIO");
    let previous = position.backing;
    const entries = page.entries.map(entry => {
      if (entry === null || typeof entry !== "object") fail("EIO");
      const name = component(entry.name, true);
      if (typeof entry.nextOffset !== "bigint" || entry.nextOffset <= 0n || entry.nextOffset > U64_MAX || entry.nextOffset === previous
        || !["file", "directory", "symlink", "character", "fifo", "socket"].includes(entry.type)) fail("EIO");
      previous = entry.nextOffset;
      return { name, type: entry.type, nextOffset: entry.nextOffset };
    });
    return { entries, eof: page.eof };
  };
  const consume = async (held: Directory, initial: Position, maximum: number, options: FsOptions): Promise<{ position: Position; page: FuseDirectoryPage }> => {
    let position = initial;
    const entries: FuseDirectoryEntry[] = [];
    while (position.synthetic && entries.length < maximum) {
      options.signal?.throwIfAborted();
      const child = position.synthetic;
      if (child.mount) {
        const attr = await dispatch(child.mount, child.mount.core.getattr!, options, child.mount.core.root, undefined, options);
        options.signal?.throwIfAborted();
        if (attr.type !== "directory") fail("ENOTDIR");
      }
      if (position.ordinal === U64_MAX) fail("ENOSPC");
      position = { ...position, ordinal: position.ordinal + 1n, synthetic: child.next };
      entries.push({ name: new Uint8Array(child.name), type: "directory", nextOffset: position.ordinal });
    }
    if (position.synthetic) return { position, page: { entries, eof: false } };
    if (held.backing === undefined) return { position, page: { entries, eof: true } };
    while (entries.length < maximum) {
      const page = await backingPage(held, position, Math.min(128, maximum - entries.length), options);
      for (const entry of page.entries) {
        // Brent's cycle detector spans pages without remembering every backend cookie.
        let { anchor, power, distance } = position;
        distance++;
        if (entry.nextOffset === anchor) fail("EIO");
        if (distance === power) { anchor = entry.nextOffset; power *= 2n; distance = 0n; }
        const shadowed = held.node.route?.children.has(key(entry.name));
        if (!shadowed && position.ordinal === U64_MAX) fail("ENOSPC");
        position = { ordinal: position.ordinal + (shadowed ? 0n : 1n), synthetic: undefined,
          backing: entry.nextOffset, anchor, power, distance };
        if (!shadowed) entries.push({ ...entry, nextOffset: position.ordinal });
      }
      if (page.eof) return { position, page: { entries, eof: true } };
    }
    return { position, page: { entries, eof: false } };
  };
  const readDirectory = async (held: Directory, offset: bigint, maxEntries: number, options: FsOptions): Promise<FuseDirectoryPage> => {
    options.signal?.throwIfAborted(); cookie(offset);
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 0 || offset > held.highWater) fail("EINVAL");
    if (maxEntries === 0) {
      const position = offset === 0n ? origin(held.node)
        : held.last.ordinal === offset ? held.last : held.checkpoints.get(offset) ?? origin(held.node);
      if (held.backing !== undefined) await backingPage(held, position, 0, options);
      return { entries: [], eof: false };
    }
    let position = origin(held.node);
    if (offset) {
      if (held.last.ordinal <= offset) position = held.last;
      for (const checkpoint of held.checkpoints.values()) {
        if (checkpoint.ordinal <= offset && checkpoint.ordinal > position.ordinal) position = checkpoint;
      }
    }
    // Synthetic-only pages still check the current retained-directory authority.
    if (position.synthetic && held.backing !== undefined) await backingPage(held, position, 0, options);
    while (position.ordinal < offset) {
      const remaining = offset - position.ordinal;
      const replay = await consume(held, position, remaining > 128n ? 128 : Number(remaining), options);
      position = replay.position;
      if (position.ordinal < offset && replay.page.eof) fail("EAGAIN");
    }
    const start = position, result = await consume(held, position, maxEntries, options);
    remember(held, start); remember(held, result.position);
    held.last = result.position;
    if (result.position.ordinal > held.highWater) held.highWater = result.position.ordinal;
    return result.page;
  };
  const mutationParent = (ino: FuseInode, input: Uint8Array): { node: Node; name: Uint8Array } => {
    const node = inode(ino), name = component(input);
    if (node.type !== "directory") fail("ENOTDIR");
    if (node.mount.readOnly || node.backing === undefined) fail("EROFS");
    if (node.route?.children.has(key(name))) throw new FsError("EBUSY");
    return { node, name };
  };
  const mutationOptions = <Options extends FuseMutationOptions>(options: Options, mount: Mount): Options => {
    const guards: (() => void)[] = [];
    const inherited = (options as Options & { [fuseCommitGuard]?: () => void })[fuseCommitGuard];
    if (options.entries !== undefined) {
      if (!Array.isArray(options.entries)) fail("EINVAL");
      options = {...options, entries: options.entries.flatMap(binding => {
        const parent = inode(binding.parent), name = component(binding.name), expected = binding.expected;
        if (parent.backing === undefined || parent.route?.children.has(key(name))) fail("ENOTSUP");
        if (parent.mount === mount) return [{...binding, parent: parent.backing, name}];
        const inspection = fuseAtomicInspections.get(parent.mount.core);
        if (!inspection || !fuseAtomicInspections.has(mount.core)) fail("ENOTSUP");
        if (expected === undefined) fail("EINVAL");
        guards.push(() => {
          const directory = inspection.getattr(parent.backing!);
          if (directory.type !== "directory" || directory.nlink === 0n) fail("EAGAIN");
          const current = inspection.lookup(parent.backing!, name);
          if (expected === null ? current !== undefined : current?.revision !== expected) fail("EAGAIN");
        });
        return [];
      })};
    }
    if (options.ancestors !== undefined) {
      if (!Array.isArray(options.ancestors)) fail("EINVAL");
      options = { ...options, ancestors: options.ancestors.flatMap(binding => {
        const parent = inode(binding.parent), child = inode(binding.ino), name = component(binding.name);
        const route = parent.route?.children.get(key(name));
        if (route?.mount) {
          if (child.route !== route) fail("EAGAIN");
          return [];
        }
        if (parent.backing === undefined || child.backing === undefined || parent.mount !== child.mount) fail("ENOTSUP");
        if (parent.mount !== mount) {
          const inspection = fuseAtomicInspections.get(parent.mount.core);
          if (!inspection || !fuseAtomicInspections.has(mount.core)) fail("ENOTSUP");
          guards.push(() => { if (!inspection.matches(parent.backing!, name, child.backing!)) fail("EAGAIN"); });
          return [];
        }
        return [{ parent: parent.backing, name, ino: child.backing }];
      }) };
    }
    if (!guards.length && options.ancestors === undefined) return options;
    if (inherited) guards.unshift(inherited);
    if (!guards.length) return options;
    const guard = () => { for (const check of guards) check(); };
    guard();
    return { ...options, [fuseCommitGuard]: guard };
  };
  const backupOptions = <Options extends FuseMutationOptions & { readonly backup?: FusePublicationBackup }>(options: Options, mount: Mount): Options => {
    const controls = mutationOptions(options, mount), backup = options.backup;
    if (!backup) return controls;
    if (inode(backup.parent).mount !== mount) throw new FsError("EXDEV");
    const { node, name } = mutationParent(backup.parent, backup.name);
    return { ...controls, backup: { ...mutationOptions(backup, mount), parent: node.backing!, name } };
  };
  const operations: Omit<FuseFileSystem, "destroy"> = {
    root: root.token,
    lookup(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent), name = component(input), route = node.route?.children.get(key(name));
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          // Ordinary lookup checks parent search authority; a mount crossing bypasses it.
          if (route?.mount && node.backing !== undefined && Reflect.get(options, fuseQuotaCensus) !== true)
            await dispatch(node.mount, node.mount.core.access!, options, node.backing, 1, options);
          options.signal?.throwIfAborted();
          if (route?.mount) {
            const attr = await dispatch(route.mount, route.mount.core.getattr!, options, route.mount.core.root, undefined, options);
            options.signal?.throwIfAborted();
            if (attr.type !== "directory") fail("ENOTDIR");
            return publish(route.mount, route.mount.core.root, route, attr, false);
          }
          let entry: FuseEntry | undefined;
          try {
            if (node.backing !== undefined) {
              try { entry = await dispatch(node.mount, node.mount.core.lookup!, options, node.backing, name, options); }
              catch (error) { if (!route || !isFsError(error, "ENOENT")) throw error; }
            }
            options.signal?.throwIfAborted();
            if (route && entry?.attr.type !== "directory") {
              if (entry) { const unwanted = entry; entry = undefined; await node.mount.core.forget(unwanted.ino, 1); }
              return publish(node.mount, undefined, route, virtualStat, false, node.boundary);
            }
            if (!entry) fail("ENOENT");
            const result = publish(node.mount, entry.ino, route, entry.attr, true, boundaryOf(node, entry)); entry = undefined;
            return result;
          } catch (error) {
            if (entry) await cleanAcquired(() => node.mount.core.forget(entry!.ino, 1), error);
            throw error;
          }
        }, node);
      });
    },
    mkdir(parent, input, mode, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.mkdir) fail("ENOTSUP");
          const acquired = await dispatchMutation(node.mount, node.mount.core.mkdir!, options, node.backing!, name, mode, mutationOptions(options, node.mount));
          try {
            const entry = publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired));
            return { ...entry, ...(acquired.cleanup ? { cleanup: acquired.cleanup } : {}),
              ...(acquired.modeRestore ? { modeRestore: ownModeRestore(acquired.modeRestore) } : {}) };
          } catch (error) {
            if (acquired.modeRestore) await cleanAcquired(() => acquired.modeRestore!.restore(), error);
            if (acquired.cleanup) await cleanAcquired(() => acquired.cleanup!.remove(), error);
            await cleanAcquired(() => node.mount.core.forget(acquired.ino, 1), error);
            throw error;
          }
        }, node);
      });
    },
    symlink(parent, input, target, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.symlink) fail("ENOTSUP");
          const acquired = await dispatchMutation(node.mount, node.mount.core.symlink!, options, node.backing!, name, target, mutationOptions(options, node.mount));
          try {
            const entry = publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired));
            return entry;
          } catch (error) {
            await cleanAcquired(() => node.mount.core.forget(acquired.ino, 1), error);
            throw error;
          }
        }, node);
      });
    },
    publish(parent, input, source, options) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.publish) fail("ENOTSUP");
          for (const binding of options.remove ?? []) {
            if (mutationParent(binding.parent, binding.name).node.mount !== node.mount) fail("ENOTSUP");
          }
          const controls = {...backupOptions(options, node.mount), ...(options.remove === undefined ? {} : {
            remove: mutationOptions({entries: options.remove}, node.mount).entries!,
          })};
          const acquired = await dispatchMutation(node.mount, node.mount.core.publish!, options, node.backing!, name, source, controls);
          try {
            const entry = publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired));
            return acquired.cleanup ? { ...entry, cleanup: acquired.cleanup } : entry;
          } catch (error) {
            if (acquired.cleanup) await cleanAcquired(() => acquired.cleanup!.remove(), error);
            await cleanAcquired(() => node.mount.core.forget(acquired.ino, 1), error);
            throw error;
          }
        }, node);
      });
    },
    publishBatch(files, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        if (!Array.isArray(files)) fail("EINVAL");
        const targets = Array.from(files, (file: FuseBatchFile) => {
          if (!file) fail("EINVAL");
          return { ...file, ...mutationParent(file.parent, file.name) };
        });
        const mount = targets[0]?.node.mount ?? root.mount;
        if (!mount.core.publishBatch || targets.some(({ node }) => node.mount !== mount)) fail("ENOTSUP");
        const controls = mutationOptions(options, mount);
        const held = new Set(targets.map(target => target.node));
        let settle!: () => void;
        const marker = new Promise<void>(resolve => { settle = resolve; });
        for (const node of held) node.pending.add(marker);
        try {
          const acquired = await dispatchMutation(mount, mount.core.publishBatch!, options,
            targets.map(({ node, name, ...file }) => ({ ...file, parent: node.backing!, name })), controls);
          const entries: FuseEntry[] = [];
          try {
            for (let index = 0; index < acquired.length; index++) {
              const entry = acquired[index]!;
              entries.push(publish(mount, entry.ino, undefined, entry.attr, true, boundaryOf(targets[index]!.node, entry)));
            }
            return entries;
          } catch (error) {
            for (const entry of entries) await cleanAcquired(() => forget(inode(entry.ino), 1), error);
            for (const entry of acquired.slice(entries.length)) await cleanAcquired(() => mount.core.forget(entry.ino, 1), error);
            throw error;
          }
        } finally { for (const node of held) { node.pending.delete(marker); retire(node); } settle(); }
      });
    },
    publishSymlink(parent, input, target, options) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.publishSymlink) fail("ENOTSUP");
          const acquired = await dispatchMutation(node.mount, node.mount.core.publishSymlink!, options, node.backing!, name, target, backupOptions(options, node.mount));
          try { return publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired)); }
          catch (error) { await cleanAcquired(() => node.mount.core.forget(acquired.ino, 1), error); throw error; }
        }, node);
      });
    },
    createAnonymous(parent, mode, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent);
        if (node.type !== "directory") fail("ENOTDIR");
        if (node.mount.readOnly || node.backing === undefined) fail("EROFS");
        return invoke(async () => {
          if (!node.mount.core.createAnonymous) fail("ENOTSUP");
          const acquired = await dispatchMutation(node.mount, node.mount.core.createAnonymous!, options, node.backing!, mode, options);
          try {
            const entry = publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired));
            const fh = Object.freeze({}) as FuseFileHandle;
            const created = nodes.get(entry.ino)!;
            handles.set(fh, { node: created, backing: acquired.fh, pending: new Set() }); created.opens++;
            return { ...entry, fh, creation: acquired.creation, ...(acquired.cleanup ? {cleanup: acquired.cleanup} : {}) };
          } catch (error) {
            if (acquired.cleanup) await cleanAcquired(() => acquired.cleanup!.remove(), error);
            await cleanAcquired(() => node.mount.core.release(acquired.ino, acquired.fh, { discard: true }), error);
            await cleanAcquired(() => node.mount.core.forget(acquired.ino, 1), error);
            throw error;
          }
        }, node);
      });
    },
    create(parent, input, options) {
      if (options.writeOperation !== undefined && options.writeOperation !== "write" && options.writeOperation !== "append") fail("EINVAL");
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (options.synchronization !== undefined && !node.mount.core.fsync) fail("ENOTSUP");
          if (!node.mount.core.create || options.writeOperation !== undefined && !node.mount.core[options.writeOperation]) fail("ENOTSUP");
          const acquired = await dispatchMutation(node.mount, node.mount.core.create!, options, node.backing!, name, mutationOptions(options, node.mount));
          try {
            const entry = publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired));
            const fh = Object.freeze({}) as FuseFileHandle;
            const created = nodes.get(entry.ino)!;
            handles.set(fh, { node: created, backing: acquired.fh, pending: new Set() }); created.opens++;
            return { ...entry, fh, creation: acquired.creation, ...(acquired.cleanup ? {cleanup: acquired.cleanup} : {}) };
          } catch (error) {
            if (acquired.cleanup) await cleanAcquired(() => acquired.cleanup!.remove(), error);
            await cleanAcquired(() => node.mount.core.release(acquired.ino, acquired.fh, { discard: true }), error);
            await cleanAcquired(() => node.mount.core.forget(acquired.ino, 1), error);
            throw error;
          }
        }, node);
      });
    },
    unlink(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.unlink) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.unlink!, options, node.backing!, name, mutationOptions(options, node.mount));
        }, node);
      });
    },
    rmdir(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.rmdir) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.rmdir!, options, node.backing!, name, mutationOptions(options, node.mount));
        }, node);
      });
    },
    trashPut(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.trashPut) fail("ENOTSUP");
          await dispatchMutation(node.mount, node.mount.core.trashPut!, options, node.backing!, name, options);
        }, node);
      });
    },
    trashList(directory, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(directory);
        if (node.type !== "directory") fail("ENOTDIR");
        if (node.backing === undefined || !node.mount.core.trashList) fail("ENOTSUP");
        return invoke(() => dispatch(node.mount, node.mount.core.trashList!, options, node.backing!, options), node);
      });
    },
    trashRestore(directory, item, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(directory);
        if (node.type !== "directory") fail("ENOTDIR");
        if (node.mount.readOnly || node.backing === undefined) fail("EROFS");
        if (!node.mount.core.trashRestore) fail("ENOTSUP");
        return invoke(() => dispatchMutation(node.mount, node.mount.core.trashRestore!, options, node.backing!, item, options), node);
      });
    },
    checkEntries(options) {
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const selected = options.entries?.[0]?.parent ?? options.ancestors?.at(-1)?.ino ?? root.token;
        const node = inode(selected);
        if (!node.mount.core.checkEntries) fail("ENOTSUP");
        await invoke(() => dispatchMutation(node.mount, node.mount.core.checkEntries!, options, mutationOptions(options, node.mount)), node);
      });
    },
    checkTreeCleanup(cleanup, ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(ino);
        if (node.backing === undefined || !node.mount.core.checkTreeCleanup) fail("ENOTSUP");
        await invoke(() => dispatchMutation(node.mount, node.mount.core.checkTreeCleanup!, options, cleanup, node.backing!, options), node);
      });
    },
    prepareTreeCleanup(parent, input, ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input), child = inode(ino);
        if (child.mount !== node.mount || child.backing === undefined) throw new FsError("EXDEV");
        return invoke(() => invoke(async () => {
          if (!node.mount.core.prepareTreeCleanup) fail("ENOTSUP");
          const cleanup = await dispatchMutation(node.mount, node.mount.core.prepareTreeCleanup!, options, node.backing!, name, child.backing!, mutationOptions(options, node.mount));
          try { options.signal?.throwIfAborted(); return cleanup; }
          catch (error) { await cleanAcquired(() => cleanup.remove(), error); throw error; }
        }, child), node);
      });
    },
    removeTree(parent, input, options) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.removeTree) fail("ENOTSUP");
          await dispatchMutation(node.mount, node.mount.core.removeTree!, options, node.backing!, name, mutationOptions(options, node.mount));
        }, node);
      });
    },
    removeRecursive(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.removeRecursive) fail("ENOTSUP");
          await dispatchMutation(node.mount, node.mount.core.removeRecursive, options, node.backing!, name, mutationOptions(options, node.mount));
        }, node);
      });
    },
    rename(parent, input, destination, newInput, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const origin = mutationParent(parent, input), target = mutationParent(destination, newInput);
        if (origin.node.mount !== target.node.mount) throw new FsError("EXDEV");
        return invoke(() => invoke(async () => {
          if (!origin.node.mount.core.rename) fail("ENOTSUP");
          await dispatchMutation(origin.node.mount, origin.node.mount.core.rename!, options, origin.node.backing!, origin.name, target.node.backing!, target.name, mutationOptions(options, origin.node.mount));
        }, target.node), origin.node);
      });
    },
    checkLink(sourceParent, sourceName, targetParent, targetName, options = {}) {
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const source = mutationParent(sourceParent, sourceName), target = mutationParent(targetParent, targetName);
        if (source.node.mount !== target.node.mount) throw new FsError("EXDEV");
        const backing = source.node.mount.core;
        if (!backing.checkLink) fail("ENOTSUP");
        return invoke(() => invoke(() => dispatch(source.node.mount, backing.checkLink!, options,
          source.node.backing!, source.name, target.node.backing!, target.name, options), target.node), source.node);
      });
    },
    link(ino, parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const source = inode(ino), { node, name } = mutationParent(parent, input);
        if (source.mount !== node.mount) throw new FsError("EXDEV");
        if (source.backing === undefined) throw new FsError("EPERM");
        return invoke(() => invoke(async () => {
          if (!node.mount.core.link) fail("ENOTSUP");
          const entry = await dispatchMutation(node.mount, node.mount.core.link!, options, source.backing!, node.backing!, name, backupOptions(options, node.mount));
          try { return publish(node.mount, entry.ino, undefined, entry.attr, true, boundaryOf(node, entry)); }
          catch (error) { await cleanAcquired(() => node.mount.core.forget(entry.ino, 1), error); throw error; }
        }, node), source);
      });
    },
    forget(ino, count) { return invoke(() => forget(inode(ino), count)); },
    getpath(ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined) {
            const pending = [{ route: tree, path: "" }];
            while (pending.length) {
              const current = pending.pop()!;
              if (current.route === node.route) return new BytePath(encoder.encode(current.path || "/"));
              for (const child of current.route.children.values()) pending.push({ route: child, path: current.path + "/" + decoder.decode(child.name) });
            }
            fail("ENOENT");
          }
          if (!node.mount.core.getpath) fail("ENOTSUP");
          const path = (await dispatch(node.mount, node.mount.core.getpath!, options, node.backing, options)).bytes();
          options.signal?.throwIfAborted();
          if (path[0] !== 47) fail("EIO");
          const prefix = encoder.encode(node.mount.path === "/" ? "" : node.mount.path);
          const result = new Uint8Array(prefix.length + (path.length === 1 && prefix.length ? 0 : path.length));
          result.set(prefix);
          if (result.length > prefix.length) result.set(path, prefix.length);
          return new BytePath(result);
        }, node);
      });
    },
    getattr(ino, fh, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = fh === undefined ? undefined : file(ino, fh), node = held?.node ?? inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined && options.expected !== undefined) fail("ENOTSUP");
          const attr = node.backing === undefined ? virtualStat : await dispatch(node.mount, node.mount.core.getattr!, options, node.backing, held?.backing, options);
          options.signal?.throwIfAborted();
          return mountStat(node.mount, node.route, attr);
        }, node, held);
      });
    },
    access(ino, mask, options = {}) {
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL");
          if (mask & 2 && (node.mount.readOnly || node.backing === undefined)) fail("EROFS");
          if (options.synchronization !== undefined && (!node.mount.core.fsync || node.backing === undefined)) fail("ENOTSUP");
          if (node.backing !== undefined) await dispatch(node.mount, node.mount.core.access!, options, node.backing, mask, options);
          options.signal?.throwIfAborted();
        }, node);
      });
    },
    getxattr(ino, name, options = {}) {
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.getxattr) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.getxattr!, options, node.backing, name, options);
        }, node);
      });
    },
    listxattr(ino, options = {}) {
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.listxattr) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.listxattr!, options, node.backing, options);
        }, node);
      });
    },
    setIoFlags(ino, fh, flags, options = {}) {
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.setIoFlags) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.setIoFlags!, options, node.backing, held.backing, flags, options);
        }, node, held);
      });
    },
    getlk(ino, fh, owner, lock, options = {}) {
      lock = { ...lock };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.getlk || !node.mount.core.setlk || !node.mount.core.releaseLocks) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.getlk!, options, node.backing, held.backing, owner, lock, options);
        }, node, held);
      });
    },
    setlk(ino, fh, owner, lock, options = {}) {
      lock = { ...lock };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.getlk || !node.mount.core.setlk || !node.mount.core.releaseLocks) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.setlk!, options, node.backing, held.backing, owner, lock, options);
        }, node, held);
      });
    },
    releaseLocks(ino, fh, owner) {
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          if (node.backing !== undefined) await node.mount.core.releaseLocks?.(node.backing, held.backing, owner);
        }, node, held);
      });
    },
    ioctl(ino, fh, operation, input, options = {}) {
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.ioctl) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.ioctl!, options, node.backing, held.backing, operation, input, options);
        }, node, held);
      });
    },
    statChild(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent), name = component(input);
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          if (node.route?.children.has(key(name)) || node.backing === undefined || !node.mount.core.statChild) fail("ENOTSUP");
          return mountStat(node.mount, undefined, await dispatch(node.mount, node.mount.core.statChild!, options, node.backing, name, options));
        }, node);
      });
    },
    statChildren(parent, inputs, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent), names = inputs.map(input => component(input));
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          if (node.backing === undefined || !node.mount.core.statChildren) fail("ENOTSUP");
          // Mount points shadow backing children; their callers stat them by path.
          const shadowed = names.map(name => !!node.route?.children.has(key(name)));
          const backed = names.filter((_, index) => !shadowed[index]);
          const stats = backed.length ? await dispatch(node.mount, node.mount.core.statChildren!, options, node.backing, backed, options) : [];
          if (stats.length !== backed.length) fail("EIO");
          let index = 0;
          return names.map((_, position) => {
            if (shadowed[position]) return new FsError("ENOTSUP");
            const stat = stats[index++]!;
            return stat instanceof FsError ? stat : mountStat(node.mount, undefined, stat);
          });
        }, node);
      });
    },
    readdirChild(parent, input, maxEntries, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent), name = input === undefined ? undefined : component(input);
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          const route = name === undefined ? node.route : node.route?.children.get(key(name));
          if (route?.children.size) fail("ENOTSUP");
          if (name !== undefined && route?.mount) {
            if (!route.mount.core.readdirChild) fail("ENOTSUP");
            if (node.backing !== undefined) await dispatch(node.mount, node.mount.core.access!, options, node.backing, 1, options);
            return dispatch(route.mount, route.mount.core.readdirChild!, options, route.mount.core.root, undefined, maxEntries, options);
          }
          if (name !== undefined && route || node.backing === undefined || !node.mount.core.readdirChild) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.readdirChild!, options, node.backing, name, maxEntries, options);
        }, node);
      });
    },
    scanTree(ino, maxEntries, maxDepth, options = {}) {
      const excluded = (options.exclude ?? []).map(name => component(name));
      options = { ...options, exclude: excluded };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(ino);
        if (node.type !== "directory") fail("ENOTDIR");
        if (!Number.isSafeInteger(maxEntries) || maxEntries < 0
          || maxDepth !== Infinity && (!Number.isSafeInteger(maxDepth) || maxDepth < 0)) fail("EINVAL");
        return invoke(async () => {
          if (maxDepth === 0) return [];
          const excludedKeys = new Set(excluded.map(key));
          const routes = [...node.route?.children.values() ?? []].filter(route => !excludedKeys.has(key(route.name)));
          if (routes.length > maxEntries) fail("ENOTSUP");
          const controls = { ...options, exclude: [...excluded, ...routes.map(route => route.name.slice())] };
          const entries = node.backing === undefined ? [] : node.mount.core.scanTree
            ? await dispatch(node.mount, node.mount.core.scanTree, controls, node.backing, maxEntries - routes.length, maxDepth, controls)
            : fail("ENOTSUP");
          if (!Array.isArray(entries) || entries.length > maxEntries - routes.length) fail("EIO");
          const hidden = new Set(controls.exclude.map(key));
          const visible = entries.filter(entry => {
            if (!(entry.path instanceof Uint8Array)) fail("EIO");
            const slash = entry.path.indexOf(47);
            return !hidden.has(key(entry.path.subarray(0, slash < 0 ? entry.path.length : slash)));
          });
          return [...visible.map(entry => entry.attr === undefined ? entry : { ...entry, attr: mountStat(node.mount, undefined, entry.attr) }), ...routes.map(route => ({ path: route.name.slice(), type: "directory" as const, fallback: true }))];
        }, node);
      });
    },
    searchCandidates(ino, query, options = {}) {
      query = { ...query }; options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(ino);
        validateSearchQuery(query);
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          if (node.route?.children.size || node.backing === undefined || !node.mount.core.searchCandidates) fail("ENOTSUP");
          const result = await dispatch(node.mount, node.mount.core.searchCandidates, options, node.backing, query, options);
          validateSearchCandidates(result, query.limit, options);
          return result;
        }, node);
      });
    },
    writeChild(parent, input, bytes, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        if (Reflect.get(options, "ancestors") !== undefined || Reflect.get(options, "entries") !== undefined) fail("ENOTSUP");
        const node = inode(parent), name = component(input);
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          if (node.route?.children.has(key(name)) || node.backing === undefined || !node.mount.core.writeChild) fail("ENOTSUP");
          if (node.mount.readOnly) fail("EROFS");
          return dispatchMutation(node.mount, node.mount.core.writeChild!, options, node.backing, name, bytes, options);
        }, node);
      });
    },
    readChild(parent, input, maxBytes, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent), name = component(input);
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          if (node.route?.children.has(key(name)) || node.backing === undefined || !node.mount.core.readChild) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.readChild!, options, node.backing, name, maxBytes, options);
        }, node);
      });
    },
    readAll(ino, maxBytes, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined || !node.mount.core.readAll) fail("ENOTSUP");
          return dispatch(node.mount, node.mount.core.readAll!, options, node.backing, maxBytes, options);
        }, node);
      });
    },
    openReadRange(ino, start, endExclusive, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined) fail("EISDIR");
          if (!node.mount.core.openReadRange) fail("ENOTSUP");
          const acquired = await dispatch(node.mount, node.mount.core.openReadRange!, options, node.backing, start, endExclusive, options);
          try {
            options.signal?.throwIfAborted();
            const fh = Object.freeze({}) as FuseFileHandle;
            handles.set(fh, { node, backing: acquired, pending: new Set() }); node.opens++;
            return fh;
          } catch (error) { await cleanAcquired(() => node.mount.core.release(node.backing!, acquired, { discard: true }), error); throw error; }
        }, node);
      });
    },
    openSnapshot(ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined) fail("EISDIR");
          if (!node.mount.core.openSnapshot) fail("ENOTSUP");
          const acquired = await dispatch(node.mount, node.mount.core.openSnapshot!, options, node.backing, options);
          try {
            options.signal?.throwIfAborted();
            const fh = Object.freeze({}) as FuseFileHandle;
            handles.set(fh, { node, backing: acquired, pending: new Set() }); node.opens++;
            return fh;
          } catch (error) { await cleanAcquired(() => node.mount.core.release(node.backing!, acquired, { discard: true }), error); throw error; }
        }, node);
      });
    },
    open(ino, options = {}) {
      if (options.writeOperation !== undefined && options.writeOperation !== "write" && options.writeOperation !== "append") fail("EINVAL");
      if (options.synchronization !== undefined && options.synchronization !== "data" && options.synchronization !== "all") fail("EINVAL");
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (options.access !== undefined && !["read", "write", "readwrite"].includes(options.access)) fail("EINVAL");
          if (options.access !== undefined && options.access !== "read" && node.mount.readOnly) fail("EROFS");
          if (node.backing === undefined) fail("EISDIR");
          if (options.synchronization !== undefined && !node.mount.core.fsync) fail("ENOTSUP");
          if (options.writeOperation !== undefined && !node.mount.core[options.writeOperation]) fail("ENOTSUP");
          const acquired = await dispatch(node.mount, node.mount.core.open!, options, node.backing, mutationOptions(options, node.mount));
          try {
            options.signal?.throwIfAborted();
            const fh = Object.freeze({}) as FuseFileHandle;
            handles.set(fh, { node, backing: acquired, pending: new Set() }); node.opens++;
            return fh;
          } catch (error) { await cleanAcquired(() => node.mount.core.release(node.backing!, acquired, { discard: true }), error); throw error; }
        }, node);
      });
    },
    fileInfo(ino, fh, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!node.mount.core.fileInfo) fail("ENOTSUP");
          const info = await dispatch(node.mount, node.mount.core.fileInfo!, options, node.backing!, held.backing, options);
          options.signal?.throwIfAborted();
          const seekable = info?.seekable;
          const appendPosition = info?.appendPosition;
          const wholeFile = info?.wholeFile;
          const publication = info?.publication;
          if (typeof seekable !== "boolean" || appendPosition !== undefined && typeof appendPosition !== "boolean"
            || wholeFile !== undefined && typeof wholeFile !== "boolean"
            || publication !== undefined && publication !== "conditional" && publication !== "staged") fail("EIO");
          return { seekable, ...(wholeFile === undefined ? {} : { wholeFile }), ...(appendPosition === undefined ? {} : { appendPosition }),
            ...(publication === undefined ? {} : { publication }) };
        }, node, held);
      });
    },
    seekEnd(ino, fh, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!node.mount.core.seekEnd) fail("ENOTSUP");
          const position = await dispatch(node.mount, node.mount.core.seekEnd!, options, node.backing!, held.backing, options);
          options.signal?.throwIfAborted();
          if (typeof position !== "bigint" || position < 0n || position > 0x7fffffffffffffffn) fail("EIO");
          return position;
        }, node, held);
      });
    },
    probeRead(ino, fh, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!node.mount.core.probeRead) fail("ENOTSUP");
          const readiness = await dispatch(node.mount, node.mount.core.probeRead!, options, node.backing!, held.backing, options);
          options.signal?.throwIfAborted();
          if (readiness !== "ready" && readiness !== "blocked" && readiness !== "unknown") fail("EIO");
          return readiness;
        }, node, held);
      });
    },
    read(ino, fh, offset, size, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (typeof offset !== "bigint" || !Number.isSafeInteger(size) || size < 0) fail("EINVAL");
          fileOffset(offset);
          const data = await dispatch(held.node.mount, held.node.mount.core.read!, options, held.node.backing!, held.backing, offset, size, options);
          options.signal?.throwIfAborted();
          if (!(data instanceof Uint8Array) || data.length > size) fail("EIO");
          return new Uint8Array(data);
        }, held.node, held);
      });
    },
    write(ino, fh, offset, bytes, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.mount.readOnly) fail("EROFS");
          if (!node.mount.core.write) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.write!, options, node.backing!, held.backing, offset, bytes, mutationOptions(options, node.mount));
        }, node, held);
      });
    },
    append(ino, fh, bytes, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.mount.readOnly) fail("EROFS");
          if (!node.mount.core.append) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.append!, options, node.backing!, held.backing, bytes, mutationOptions(options, node.mount));
        }, node, held);
      });
    },
    flush(ino, fh, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!node.mount.core.flush) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.flush!, options, node.backing!, held.backing, options);
        }, node, held);
      });
    },
    fsync(ino, fh, dataOnly, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = file(ino, fh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!node.mount.core.fsync) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.fsync!, options, node.backing!, held.backing, dataOnly, options);
        }, node, held);
      });
    },
    setattr(ino, changes, fh, options = {}) {
      options = { ...options };
      changes = { ...changes };
      return invoke(async () => {
        const held = fh === undefined ? undefined : file(ino, fh), node = held?.node ?? inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.route) throw new FsError("EBUSY");
          if (node.mount.readOnly || node.backing === undefined) fail("EROFS");
          if (!node.mount.core.setattr) fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.setattr!, options, node.backing, changes, held?.backing, mutationOptions(options, node.mount));
        }, node, held);
      });
    },
    release(ino, fh, options) { return invoke(() => release(fh, file(ino, fh), options)); },
    confirmFollow(proof, options = {}) {
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const link = inode(proof.link.ino), parent = inode(proof.link.parent), root = inode(proof.root);
        if (root.mount !== link.mount || parent.mount !== link.mount) return fail("EACCES");
        if (link.backing === undefined || root.backing === undefined || parent.backing === undefined) return fail("EACCES");
        const held = { ...proof, root: root.backing, link: { ...proof.link, parent: parent.backing, ino: link.backing } };
        return invoke(() => invoke(() => invoke(async () => {
          const confirm = link.mount.core.confirmFollow;
          if (confirm) await dispatch(link.mount, confirm, options, held, options);
        }, link), parent), root);
      });
    },
    readlink(ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined) fail("EINVAL");
          const target = await dispatch(node.mount, node.mount.core.readlink!, options, node.backing, options);
          options.signal?.throwIfAborted();
          if (!(target instanceof Uint8Array) || target.includes(0)) fail("EIO");
          return new Uint8Array(target);
        }, node);
      });
    },
    opendir(ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          const acquired = node.backing === undefined ? undefined : await dispatch(node.mount, node.mount.core.opendir!, options, node.backing, options);
          try {
            options.signal?.throwIfAborted();
            const dh = Object.freeze({}) as FuseDirectoryHandle;
            directories.set(dh, { node, ...(acquired === undefined ? {} : { backing: acquired }),
              checkpoints: new Map(), last: origin(node), highWater: 0n,
              pending: new Set(), queue: Promise.resolve() }); node.opens++;
            return dh;
          } catch (error) {
            if (acquired !== undefined) await cleanAcquired(() => node.mount.core.releasedir(node.backing!, acquired), error);
            throw error;
          }
        }, node);
      });
    },
    readdir(ino, dh, offset, maxEntries, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = directory(ino, dh);
        return invoke(async () => {
          const result = held.queue.then(() => readDirectory(held, offset, maxEntries, options));
          held.queue = result.then(() => {}, () => {});
          return result;
        }, held.node, held);
      });
    },
    fsyncdir(ino, dh, dataOnly, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = directory(ino, dh), node = held.node;
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (typeof dataOnly !== "boolean") fail("EINVAL");
          if (held.backing === undefined || !node.mount.core.fsyncdir) return fail("ENOTSUP");
          return dispatchMutation(node.mount, node.mount.core.fsyncdir, options, node.backing!, held.backing, dataOnly, options);
        }, node, held);
      });
    },
    releasedir(ino, dh) { return invoke(() => releasedir(dh, directory(ino, dh))); },
  };
  const core: FuseFileSystem = {
    ...operations,
    destroy() {
      if (destruction) return destruction;
      closed = true;
      destructionAbort.abort(new FsError("EBADF"));
      destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...active]);
        const restored = await Promise.allSettled([...modeRestores].map(lease => lease.restore()));
        const released = await Promise.allSettled([
          ...[...handles].map(([fh, held]) => release(fh, held, { discard: true })),
          ...[...directories].map(([dh, held]) => releasedir(dh, held)),
        ]);
        const forgotten = await Promise.allSettled([...nodes.values()].filter(node => node.references > 0).map(node => forget(node, node.references)));
        while (retirements.size) await Promise.allSettled([...retirements]);
        nodes.clear(); identities.clear(); synthetic.clear(); mountRoots.clear();
        if (cleanupFailure) throw cleanupFailure.reason;
        const failure = [...restored, ...released, ...forgotten].find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      return destruction;
    },
  };
  for (const method of ["getlk", "setlk", "releaseLocks", "getxattr", "listxattr", "ioctl", "setIoFlags", "getpath", "write", "append", "setattr", "flush", "fsync", "create", "mkdir", "unlink", "rmdir", "removeTree", "removeRecursive", "prepareTreeCleanup", "checkTreeCleanup", "checkEntries", "trashPut", "trashList", "trashRestore", "rename", "checkLink", "link", "symlink", "publish", "publishBatch", "publishSymlink"] as const) {
    if (!mounts.some(mount => typeof mount.core[method] === "function")) delete core[method];
  }
  if (mounts.every(mount => fuseAtomicInspections.has(mount.core))) {
    const inspect = (ino: FuseInode): Node => {
      if (closed) fail("EBADF");
      return inode(ino);
    };
    fuseAtomicInspections.set(core, {
      getattr(ino) {
        const node = inspect(ino);
        return node.backing === undefined ? { ...virtualStat }
          : mountStat(node.mount, node.route, fuseAtomicInspections.get(node.mount.core)!.getattr(node.backing));
      },
      lookup(parent, input) {
        const node = inspect(parent), name = component(input), route = node.route?.children.get(key(name));
        if (node.type !== "directory") fail("ENOTDIR");
        if (route?.mount) return mountStat(route.mount, route,
          fuseAtomicInspections.get(route.mount.core)!.getattr(route.mount.core.root));
        const stat = node.backing === undefined ? undefined
          : fuseAtomicInspections.get(node.mount.core)!.lookup(node.backing, name);
        return route && stat?.type !== "directory" ? { ...virtualStat }
          : stat && mountStat(node.mount, route, stat);
      },
      matches(parent, input, ino) {
        const node = inspect(parent), child = inspect(ino), name = component(input), route = node.route?.children.get(key(name));
        if (node.type !== "directory") fail("ENOTDIR");
        if (route?.mount) return child === mountRoots.get(route.mount);
        if (child.mount !== node.mount || child.route !== route) return false;
        const inspection = fuseAtomicInspections.get(node.mount.core)!;
        if (child.backing === undefined) return !!route
          && (node.backing === undefined || inspection.lookup(node.backing, name)?.type !== "directory");
        return node.backing !== undefined && inspection.matches(node.backing, name, child.backing);
      },
    });
  }
  if (!mounts.some(mount => mount.core.readAll)) delete core.readAll;
  if (!mounts.some(mount => mount.core.statChild)) delete core.statChild;
  if (!mounts.some(mount => mount.core.statChildren)) delete core.statChildren;
  if (!mounts.some(mount => mount.core.readdirChild)) delete core.readdirChild;
  if (!mounts.some(mount => mount.core.scanTree)) delete core.scanTree;
  if (!mounts.some(mount => mount.core.searchCandidates)) delete core.searchCandidates;
  if (!mounts.some(mount => mount.core.readChild)) delete core.readChild;
  if (!mounts.some(mount => mount.core.writeChild)) delete core.writeChild;
  registerFuseIdentity(core, (ino, options) => invoke(async () => {
    const node = inode(ino);
    return invoke(async () => node.backing === undefined ? { domain: core, node, isolated: true }
      : resolveFuseIdentity(node.mount.core, node.backing, options), node);
  }));
  core.sameInode = (ino, other, options = {}) => invoke(async () => {
    options.signal?.throwIfAborted();
    const left = inode(ino), right = inode(other);
    return invoke(() => invoke(async () => {
      if (left.backing === undefined || right.backing === undefined) return left === right;
      return compareFuseInodes(left.mount.core, left.backing, right.mount.core, right.backing, options);
    }, right), left);
  });
  registerFuseCensus(core, (inodes, limits, options, admission) => {
    if (closed) fail("EBADF");
    options.signal?.throwIfAborted();
    // A single root mount has exactly its backing namespace. Synthetic routes
    // and shadowed subtrees retain the general accounting traversal.
    if (mounts.length !== 1 || retirements.size) return undefined;
    const mapped = new Map(inodes.map(ino => [ino, inode(ino).backing!]));
    if (new Set(mapped.values()).size !== mapped.size) return undefined;
    const current = fuseQuotaCensuses.get(root.mount.core)?.([...mapped.values()], limits, options,
      admission && { ...admission, target: mapped.get(admission.target)!,
        metadata: new Map([...admission.metadata].map(([ino, count]) => [mapped.get(ino)!, count])) });
    // Mount paging dispatches smaller backing pages; caller scopes below the
    // mount must keep their actual per-page admission sequence.
    if (!current || current.charge) return undefined;
    return { ...current, entries: new Map([...mapped].map(([ino, backing]) => [ino, current.entries.get(backing)!])) };
  });
  return core;
}
