import { FsError, isFsError } from "../../contracts/errors.js";
import type { FsOptions } from "../../contracts/filesystem.js";
import type { FuseDirectoryEntry, FuseDirectoryHandle, FuseDirectoryPage, FuseEntry, FuseFileHandle, FuseFileSystem, FuseInode } from "../../contracts/fuse.js";
import { fileOffset, type ExactFileStat } from "../../contracts/object.js";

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
function fail(code: "EBADF" | "EINVAL" | "ENOTSUP" | "ENOTDIR" | "ENOENT" | "EISDIR" | "EROFS" | "ENOSPC" | "EIO" | "EAGAIN"): never {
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
  const nodes = new Map<FuseInode, Node>();
  const identities = new Map<Mount, Map<FuseInode, Map<Route | undefined, Map<Node | "self", Node>>>>();
  const synthetic = new Map<Route, Map<Node | "self", Node>>();
  const handles = new Map<FuseFileHandle, Handle>();
  const directories = new Map<FuseDirectoryHandle, Directory>();
  const active = new Set<Promise<void>>();
  const retirements = new Set<Promise<void>>();
  const mountRoots = new Map<Mount, Node>();
  const publicationAbort = new AbortController();
  let closed = false;
  let destruction: Promise<void> | undefined;
  let cleanupFailure: { reason: unknown } | undefined;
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
  const publish = (mount: Mount, backing: FuseInode | undefined, route: Route | undefined, attr: ExactFileStat, acquired: boolean, boundary: Node | "self" = mountRoots.get(mount)!): FuseEntry => {
    const domain = boundary === "self" || boundary.boundary === boundary && boundary.mount === mount
      && boundary.backing === backing && boundary.route === route ? "self" : boundary;
    const existing = (backing === undefined ? synthetic.get(route!) : identities.get(mount)?.get(backing)?.get(route))?.get(domain);
    const node = existing ?? allocate(mount, attr.type, backing, route, domain === "self" ? undefined : domain);
    if (node.references === Number.MAX_SAFE_INTEGER || acquired && node.backingReferences === Number.MAX_SAFE_INTEGER) fail("ENOSPC");
    node.references++; if (acquired) node.backingReferences++;
    return { ino: node.token, attr: { ...attr }, boundary: node.boundary.token };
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
    const admitted = [...node.pending];
    node.references -= count;
    let settle!: () => void;
    const marker = new Promise<void>(resolve => { settle = resolve; });
    node.pending.add(marker);
    try {
      await Promise.allSettled(admitted);
      const forwarded = Math.min(count, Math.max(0, node.backingReferences - (node.dependents ? 1 : 0)));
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
  const release = async (fh: FuseFileHandle, held: Handle): Promise<void> => {
    handles.delete(fh);
    const node = held.node, admitted = [...node.pending];
    node.opens--; node.closing++;
    try { await Promise.allSettled(admitted); await node.mount.core.release(node.backing!, held.backing); }
    finally { node.closing--; retire(node); }
  };
  const releasedir = async (dh: FuseDirectoryHandle, held: Directory): Promise<void> => {
    directories.delete(dh);
    const node = held.node, admitted = [...node.pending];
    node.opens--; node.closing++;
    try {
      await Promise.allSettled(admitted);
      if (held.backing !== undefined) {
        // Keep the existing token alive for boundaries and operations admitted during close.
        if (mountRoots.get(node.mount) !== node && (node.dependents || node.pending.size) && !node.backingReferences && node.boundaryDirectory === undefined) {
          node.boundaryDirectory = held.backing;
        } else await node.mount.core.releasedir(node.backing!, held.backing);
      }
    } finally {
      held.checkpoints.clear(); node.closing--; retire(node);
    }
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
    const page = await held.node.mount.core.readdir(held.node.backing!, held.backing!, position.backing, maximum, options);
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
        const attr = await child.mount.core.getattr(child.mount.core.root, undefined, options);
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
  const operations: Omit<FuseFileSystem, "destroy"> = {
    root: root.token,
    lookup(parent, input, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const node = inode(parent), name = component(input), route = node.route?.children.get(key(name));
        if (node.type !== "directory") fail("ENOTDIR");
        return invoke(async () => {
          if (node.backing !== undefined) await node.mount.core.access(node.backing, 1, options);
          options.signal?.throwIfAborted();
          if (route?.mount) {
            const attr = await route.mount.core.getattr(route.mount.core.root, undefined, options);
            options.signal?.throwIfAborted();
            if (attr.type !== "directory") fail("ENOTDIR");
            return publish(route.mount, route.mount.core.root, route, attr, false);
          }
          let entry: FuseEntry | undefined;
          try {
            if (node.backing !== undefined) {
              try { entry = await node.mount.core.lookup(node.backing, name, options); }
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
          const acquired = await node.mount.core.mkdir(node.backing!, name, mode, options);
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
    symlink(parent, input, target, options = {}) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.symlink) fail("ENOTSUP");
          const acquired = await node.mount.core.symlink(node.backing!, name, target, options);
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
      options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, publicationAbort.signal]) : publicationAbort.signal };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.publish) fail("ENOTSUP");
          const acquired = await node.mount.core.publish(node.backing!, name, source, options);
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
    create(parent, input, options) {
      options = { ...options };
      return invoke(async () => {
        options.signal?.throwIfAborted();
        const { node, name } = mutationParent(parent, input);
        return invoke(async () => {
          if (!node.mount.core.create) fail("ENOTSUP");
          const acquired = await node.mount.core.create(node.backing!, name, options);
          try {
            const entry = publish(node.mount, acquired.ino, undefined, acquired.attr, true, boundaryOf(node, acquired));
            const fh = Object.freeze({}) as FuseFileHandle;
            const created = nodes.get(entry.ino)!;
            handles.set(fh, { node: created, backing: acquired.fh, pending: new Set() }); created.opens++;
            return { ...entry, fh, creation: acquired.creation };
          } catch (error) {
            await cleanAcquired(() => node.mount.core.release(acquired.ino, acquired.fh), error);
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
          await node.mount.core.unlink(node.backing!, name, options);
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
          await node.mount.core.rmdir(node.backing!, name, options);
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
          await origin.node.mount.core.rename(origin.node.backing!, origin.name, target.node.backing!, target.name, options);
        }, target.node), origin.node);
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
          const entry = await node.mount.core.link(source.backing!, node.backing!, name, options);
          try { return publish(node.mount, entry.ino, undefined, entry.attr, true, boundaryOf(node, entry)); }
          catch (error) { await cleanAcquired(() => node.mount.core.forget(entry.ino, 1), error); throw error; }
        }, node), source);
      });
    },
    forget(ino, count) { return invoke(() => forget(inode(ino), count)); },
    getattr(ino, fh, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const held = fh === undefined ? undefined : file(ino, fh), node = held?.node ?? inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          const attr = node.backing === undefined ? virtualStat : await node.mount.core.getattr(node.backing, held?.backing, options);
          options.signal?.throwIfAborted();
          return { ...attr };
        }, node, held);
      });
    },
    access(ino, mask, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (!Number.isInteger(mask) || mask < 0 || mask > 7) fail("EINVAL");
          if (mask & 2 && (node.mount.readOnly || node.backing === undefined)) fail("EROFS");
          if (node.backing !== undefined) await node.mount.core.access(node.backing, mask, options);
          options.signal?.throwIfAborted();
        }, node);
      });
    },
    open(ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (options.access !== undefined && !["read", "write", "readwrite"].includes(options.access)) fail("EINVAL");
          if (options.access !== undefined && options.access !== "read" && node.mount.readOnly) fail("EROFS");
          if (node.backing === undefined) fail("EISDIR");
          const acquired = await node.mount.core.open(node.backing, options);
          try {
            options.signal?.throwIfAborted();
            const fh = Object.freeze({}) as FuseFileHandle;
            handles.set(fh, { node, backing: acquired, pending: new Set() }); node.opens++;
            return fh;
          } catch (error) { await cleanAcquired(() => node.mount.core.release(node.backing!, acquired), error); throw error; }
        }, node);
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
          const data = await held.node.mount.core.read(held.node.backing!, held.backing, offset, size, options);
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
          return node.mount.core.write(node.backing!, held.backing, offset, bytes, options);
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
          return node.mount.core.append(node.backing!, held.backing, bytes, options);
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
          return node.mount.core.flush(node.backing!, held.backing, options);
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
          return node.mount.core.fsync(node.backing!, held.backing, dataOnly, options);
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
          if (node.mount.readOnly || node.backing === undefined) fail("EROFS");
          if (!node.mount.core.setattr) fail("ENOTSUP");
          return node.mount.core.setattr(node.backing, changes, held?.backing, options);
        }, node, held);
      });
    },
    release(ino, fh) { return invoke(() => release(fh, file(ino, fh))); },
    readlink(ino, options = {}) {
      options = { ...options };
      return invoke(async () => {
        const node = inode(ino);
        return invoke(async () => {
          options.signal?.throwIfAborted();
          if (node.backing === undefined) fail("EINVAL");
          const target = await node.mount.core.readlink(node.backing, options);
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
          const acquired = node.backing === undefined ? undefined : await node.mount.core.opendir(node.backing, options);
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
    releasedir(ino, dh) { return invoke(() => releasedir(dh, directory(ino, dh))); },
  };
  const core: FuseFileSystem = {
    ...operations,
    destroy() {
      if (destruction) return destruction;
      closed = true;
      publicationAbort.abort(new FsError("EBADF"));
      destruction = Promise.resolve().then(async () => {
        await Promise.allSettled([...active]);
        const released = await Promise.allSettled([
          ...[...handles].map(([fh, held]) => release(fh, held)),
          ...[...directories].map(([dh, held]) => releasedir(dh, held)),
        ]);
        const forgotten = await Promise.allSettled([...nodes.values()].filter(node => node.references > 0).map(node => forget(node, node.references)));
        while (retirements.size) await Promise.allSettled([...retirements]);
        nodes.clear(); identities.clear(); synthetic.clear(); mountRoots.clear();
        if (cleanupFailure) throw cleanupFailure.reason;
        const failure = [...released, ...forgotten].find(result => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
      });
      return destruction;
    },
  };
  for (const method of ["write", "append", "setattr", "flush", "fsync", "create", "mkdir", "unlink", "rmdir", "rename", "link", "symlink", "publish"] as const) {
    if (!mounts.every(mount => typeof mount.core[method] === "function")) delete core[method];
  }
  return core;
}
